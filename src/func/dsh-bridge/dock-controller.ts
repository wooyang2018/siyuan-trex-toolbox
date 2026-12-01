/**
 * Dock 控制器
 *
 * 把原 initDock 闭包内的所有运行时状态封装成 class，
 * 按职责分组（媒体加载 / 拖拽 / 标签 / 提示词 / resize），
 * 统一通过 dispose() 清理监听器和定时器。
 */

import { showMessage } from 'siyuan';

import { buildDockLayout, type DockLayout } from './dock-layout';
import { injectTextToWebview, injectTextToWebviewComposer } from './inject-text';
import type { DshEndpoint } from './dsh-token';
import { captureSelectedText } from './drag-payload';
import { formatBlockReference, readBlockMeta, type BlockMeta } from './block-payload';

// ===== 与 index.tsx 共享的接口（避免循环依赖） =====

/** 把文本送进 AI 输入框的结果 */
export type SendResult = 'injected' | 'clipboard';

export interface PromptPreset {
    id: string;
    icon: string;
    name: string;
    template: string;
}

/** 拖整块时插入什么 */
export type BlockDragPayload = 'meta' | 'markdown';

export interface DockConfig {
    prompts: PromptPreset[];
    promptBarOpen: boolean;
    /** meta：只插一行块引用；markdown：插整块 Markdown（旧行为） */
    blockDragPayload: BlockDragPayload;
    /** meta 模式的模板，支持 {id} {type} {doc} {anchor} */
    blockRefTemplate: string;
}

/** 由调用方注入的副作用：避免本文件直接耦合 plugin/IO 层 */
export interface DockDeps {
    /** 解析提示词模板（替换 {{selection}} 等变量） */
    resolveTemplate: (template: string) => Promise<string>;
    /** 文本复制到剪贴板（带降级） */
    copyToClipboard: (text: string) => void;
    /** 从 DOM 节点提取思源块 ID */
    blockIdFromElement: (target: EventTarget | null) => string | null;
    /** 从 DataTransfer 提取思源块 ID */
    blockIdFromTransfer: (dt: DataTransfer | null) => string | null;
    /** 当前活动文档 ID（meta 引用的 doc 字段） */
    currentDocId: () => string;
    /** 配置变更后持久化（用于 promptBarOpen 等 dock 内部修改） */
    saveConfig: () => void;
    /** 是否使用 webview（Electron 桌面端）；否则使用 iframe */
    useWebview: boolean;
    /** 获取块的 Markdown 内容（清理 IAL 后），失败时降级返回块 ID */
    fetchBlockContent: (blockId: string) => Promise<string>;
    /**
     * 解析当前可用的 DSH 地址。
     * 没有可用的地址就返回 missing——不猜端口、不编 token。
     * refresh 表示绕过缓存重读记录文件。
     */
    resolveUrl: (refresh?: boolean) => DshEndpoint;
}

const BLOCK_ID_TEXT_TYPE = 'text/siyuan-block-id';

// ===== 控制器 =====

export class DockController {
    private dockEl: HTMLElement;
    private cfg: DockConfig;
    private deps: DockDeps;
    private layout!: DockLayout;

    // ── 媒体加载状态 ──
    private media: HTMLIFrameElement | any = null;
    private loadTimeout: ReturnType<typeof setTimeout> | null = null;
    private retryTimer: ReturnType<typeof setInterval> | null = null;
    private hasLoaded = false;
    private retrying = false;
    /** 当前实际加载的地址（用于等待层显示与重试比对） */
    private currentTarget = '';

    // ── 拖拽状态 ──
    private dragDepth = 0;
    private activeDragId: string | null = null;
    /** 本次拖动携带的选中文本；为空表示拖的是整块 */
    private activeDragText = '';
    /** 本次拖动目标的块信息；drop 时同步生成 meta 引用，不再取整块正文 */
    private activeDragMeta: BlockMeta | null = null;

    // ── 认证状态 ──
    /** 当前页面是否停在 DSH 的 401 认证页 */
    private authGated = false;
    /** 是否已为本次加载尝试过「用新 token 重连」，避免重连循环 */
    private authRetryDone = false;
    /** 没有地址时的重试定时器（记录一出现就建媒体） */
    private endpointTimer: ReturnType<typeof setInterval> | null = null;

    // ── resize / 边缘拖动状态 ──
    private ro: ResizeObserver | null = null;
    private resizeTimer: ReturnType<typeof setTimeout> | null = null;
    private edgeDrag = false;

    constructor(dockEl: HTMLElement, cfg: DockConfig, deps: DockDeps) {
        this.dockEl = dockEl;
        this.cfg = cfg;
        this.deps = deps;
    }

    /** 入口：构建布局、绑定事件、启动加载 */
    mount(): void {
        this.dockEl.style.cssText =
            'width:100%;height:100%;min-width:200px;min-height:180px;overflow:hidden;' +
            'box-sizing:border-box;display:flex;flex-direction:column;' +
            'border:1px solid var(--b3-border-color);border-radius:4px;';

        this.layout = buildDockLayout(this.deps.useWebview);
        const { promptBar, mediaContainer } = this.layout;
        this.dockEl.append(promptBar, mediaContainer);

        this.bindPromptToggle();
        this.bindDropHint();
        this.bindGlobalDrag();
        this.bindResize();
        this.bindEdgeDrag();
        this.bindAuthPanel();

        this.renderPromptBar();
        this.updateDropHint();
        this.createMedia();
    }

    /** 销毁：清理所有监听器、定时器、媒体元素 */
    dispose(): void {
        this.stopRetry();
        this.stopEndpointWatch();
        this.clearTimer('loadTimeout');
        this.clearTimer('resizeTimer');
        this.ro?.disconnect();
        this.ro = null;

        document.removeEventListener('mouseup', this.onMouseUp);
        document.removeEventListener('dragstart', this.onDragStart, false);
        document.removeEventListener('dragend', this.onDragEnd, true);

        const { mediaContainer } = this.layout;
        mediaContainer.removeEventListener('dragenter', this.onDragEnter);
        mediaContainer.removeEventListener('dragleave', this.onDragLeave);
        mediaContainer.removeEventListener('drop', this.onDrop);

        this.hideDrop();
        this.activeDragId = null;
        this.activeDragText = '';
        this.activeDragMeta = null;
        this.destroyMedia();
    }

    // ===== 对外能力：菜单 / 快捷键把内容送进 AI 输入框 =====

    /** dock 元素是否还在页面里（关闭侧边栏后为 false） */
    isMounted(): boolean {
        return this.dockEl.isConnected;
    }

    /**
     * 把文本送进当前 AI 网页的输入框。
     *
     * 桌面端通过 webview 注入；浏览器端 iframe 跨域无法注入，
     * 或页面还没加载完成时，降级为复制到剪贴板。
     */
    async sendText(text: string): Promise<SendResult> {
        if (!text.trim()) return 'clipboard';

        if (this.deps.useWebview && this.media && this.hasLoaded && !this.authGated) {
            const result = await injectTextToWebviewComposer(this.media, text);
            if (result === 'ok') return 'injected';
        }

        this.deps.copyToClipboard(text);
        return 'clipboard';
    }

    // ===== 工具 =====

    /**
     * 当前可用的 DSH 地址。
     *
     * 没有可用的地址就返回 missing —— 不猜端口、不编 token。
     * 猜错的代价是把「失败」伪装成「加载中」，用户会更难判断。
     */
    private getEndpoint(refresh = false): DshEndpoint {
        try {
            return this.deps.resolveUrl(refresh);
        } catch {
            return { kind: 'missing', reason: 'bad-record' };
        }
    }

    private clearTimer(key: 'loadTimeout' | 'resizeTimer'): void {
        const t = this[key];
        if (t) {
            clearTimeout(t);
            this[key] = null;
        }
    }

    // ===== 提示词栏 =====

    private updatePromptBarVisibility = (): void => {
        const open = this.cfg.promptBarOpen;
        const { chipsContainer, promptBar, toggleBtn } = this.layout;
        chipsContainer.style.display = open ? 'flex' : 'none';
        // 折叠时 promptBar 只剩 toggle 按钮，收紧高度
        promptBar.style.paddingBottom = open ? '3px' : '0';
        promptBar.style.paddingTop = open ? '3px' : '0';
        toggleBtn.textContent = open ? '▲' : '▼';
    };

    private renderPromptBar = (): void => {
        const { chipsContainer, promptBar } = this.layout;
        chipsContainer.innerHTML = '';

        if (this.cfg.prompts.length === 0) {
            promptBar.style.display = 'none';
            return;
        }
        promptBar.style.display = 'flex';

        this.cfg.prompts.forEach((preset) => {
            const chip = this.buildPromptChip(preset);
            chipsContainer.appendChild(chip);
        });

        this.updatePromptBarVisibility();
    };

    private buildPromptChip(preset: PromptPreset): HTMLButtonElement {
        const chip = document.createElement('button');
        chip.className = 'b3-button b3-button--outline';
        chip.style.cssText =
            'padding:1px 8px;font-size:11px;height:22px;line-height:1;' +
            'display:inline-flex;align-items:center;gap:3px;flex-shrink:0;cursor:pointer;';
        chip.title = preset.template;

        const iconSpan = document.createElement('span');
        iconSpan.textContent = preset.icon;
        iconSpan.style.fontSize = '12px';

        const nameSpan = document.createElement('span');
        nameSpan.textContent = preset.name || preset.id;

        chip.append(iconSpan, nameSpan);
        chip.addEventListener('click', () => this.handlePromptClick(preset, chip));
        return chip;
    }

    private async handlePromptClick(preset: PromptPreset, chip: HTMLButtonElement): Promise<void> {
        if (!preset.template.trim()) {
            showMessage('该提示词模板为空', 1500, 'error');
            return;
        }

        chip.disabled = true;
        chip.style.opacity = '0.5';

        try {
            const resolved = await this.deps.resolveTemplate(preset.template);

            if (this.deps.useWebview && this.media) {
                // 使用 webview 中心坐标，以命中焦点区域
                const rect = (this.media as HTMLElement).getBoundingClientRect();
                const cx = rect.left + rect.width / 2;
                const cy = rect.top + rect.height / 2;
                const result = await injectTextToWebview(this.media, resolved, cx, cy);
                if (result === 'ok') {
                    showMessage(`✓ ${preset.name}`, 1500, 'info');
                } else {
                    this.deps.copyToClipboard(resolved);
                    showMessage('已复制到剪贴板，请在 AI 输入框粘贴', 2500, 'info');
                }
            } else {
                this.deps.copyToClipboard(resolved);
                showMessage('已复制到剪贴板，请在 AI 输入框粘贴', 2500, 'info');
            }
        } finally {
            chip.disabled = false;
            chip.style.opacity = '';
        }
    }

    private bindPromptToggle(): void {
        this.layout.toggleBtn.addEventListener('click', () => {
            this.cfg.promptBarOpen = !this.cfg.promptBarOpen;
            this.updatePromptBarVisibility();
            this.deps.saveConfig();
        });
    }

    // ===== 状态显示（等待 / 媒体）=====

    /**
     * 覆盖层状态。
     *
     * - `waiting`：有地址但加载失败，正在重试（搭配 startRetry 自动恢复）
     * - `auth`   ：有地址，但页面回的是 DSH 的 401 认证页
     * - `missing`：**连地址都没有**（DSH 未启动 / 未加载 siyuan-web-url 行 / 未接入）
     * - `media`  ：加载成功且可用
     */
    private setOverlay(state: 'waiting' | 'auth' | 'missing' | 'media'): void {
        const { waitingEl, authEl, authTitleEl, authDetailEl, authOpenBtn } = this.layout;

        if (state === 'waiting') {
            waitingEl.querySelector<HTMLElement>('.ai-url')!.textContent = this.currentTarget;
        }
        waitingEl.style.display = state === 'waiting' ? 'flex' : 'none';
        authEl.style.display = state === 'auth' || state === 'missing' ? 'flex' : 'none';

        if (state === 'auth') {
            authTitleEl.textContent = 'DeepSeek Harness 还没接上';
            authDetailEl.innerHTML =
                '到「插件设置 → AI 侧边栏 → 接入 DeepSeek Harness」做一次接入，' +
                '之后侧栏会自动拿到地址。<br>（接入需要先退出 DeepSeek Harness）';
            authOpenBtn.style.display = '';
        } else if (state === 'missing') {
            authTitleEl.textContent = '还没有拿到 DeepSeek Harness 的地址';
            authDetailEl.innerHTML =
                '先确认 DeepSeek Harness 已启动、并且加载了 <code>siyuan-web-url</code> 行；<br>' +
                '若尚未接入，到「插件设置 → AI 侧边栏 → 接入 DeepSeek Harness」完成一次接入。';
            // 没有地址时「用浏览器打开」无意义
            authOpenBtn.style.display = 'none';
        }
    }

    /**
     * 页面加载完成后判断是不是撞上了 DSH 的认证门槛。
     *
     * DSH 的 `GET /` 在未认证时返回 401，正文是一行纯文本
     * `dsh web authentication required; ...`。webview 拿不到状态码，
     * 所以直接读正文判断，命中就换成可操作面板。
     */
    private async detectAuthGate(): Promise<boolean> {
        if (!this.deps.useWebview || !this.media) return false;
        try {
            const text = await (this.media as any).executeJavaScript(
                'document.body && document.body.innerText ? document.body.innerText.slice(0, 400) : ""'
            );
            return typeof text === 'string' && /authentication required/i.test(text);
        } catch {
            return false;
        }
    }

    /** 加载完成后的收尾：先判认证，再决定露出 webview 还是说明面板 */
    private async settleLoaded(): Promise<void> {
        const gated = await this.detectAuthGate();
        // 探测期间 dock 可能已被销毁或重建
        if (!this.media || !this.hasLoaded) return;
        this.authGated = gated;

        // 撞到认证时重读一次记录：DSH 可能是刚重启、记录刚刷新。
        // 拿到不同地址就自动重连一次，不给用户留手动步骤。
        if (gated && !this.authRetryDone) {
            const endpoint = this.getEndpoint(true);
            if (endpoint.kind === 'ready' && endpoint.url !== this.currentTarget) {
                this.authRetryDone = true;
                this.rebuildMedia();
                return;
            }
        }

        this.setOverlay(gated ? 'auth' : 'media');
    }

    private bindAuthPanel(): void {
        this.layout.authOpenBtn.addEventListener('click', () => this.openExternally());
    }

    /** 用系统浏览器打开（那边可能已有有效 cookie） */
    private openExternally(): void {
        const endpoint = this.getEndpoint();
        if (endpoint.kind !== 'ready') return;
        const url = endpoint.url;
        try {
            const electron = (window as any)?.require?.('electron');
            if (electron?.shell?.openExternal) {
                electron.shell.openExternal(url);
                return;
            }
            window.open(url, '_blank');
        } catch {
            this.deps.copyToClipboard(url);
            showMessage('无法打开浏览器，地址已复制到剪贴板', 2500, 'info');
        }
    }

    /** 重建媒体元素（地址变更后重新连接） */
    private rebuildMedia(): void {
        this.stopRetry();
        this.hasLoaded = false;
        this.authGated = false;
        this.clearTimer('loadTimeout');
        this.destroyMedia();
        this.createMedia();
    }

    // ===== 拖拽 =====

    /** 根据 useWebview 更新拖拽提示文案 */
    private updateDropHint = (): void => {
        const { dropHint } = this.layout;
        const blockHint = this.cfg.blockDragPayload === 'markdown'
            ? '拖块发整块 Markdown'
            : '拖块只发一行块引用（含块 ID）';
        if (this.deps.useWebview) {
            dropHint.innerHTML =
                `<span style="font-size:22px;">📝</span>
                 <span>松开鼠标，把选中文本或块引用插入光标处</span>
                 <span style="font-size:11px;opacity:0.7;">（拖选区只发选区，${blockHint}）</span>`;
        } else {
            dropHint.innerHTML =
                `<span style="font-size:22px;">📋</span>
                 <span>松开鼠标，把选中文本或块引用复制到剪贴板</span>
                 <span style="font-size:11px;opacity:0.7;">在 DSH 输入框中 Ctrl+V 粘贴即可（${blockHint}）</span>`;
        }
    };

    private showDrop = (): void => {
        if (!this.activeDragId) return;
        const { dropHint } = this.layout;
        dropHint.style.display = 'flex';
        dropHint.style.pointerEvents = 'auto';
    };

    private hideDrop = (): void => {
        this.dragDepth = 0;
        const { dropHint } = this.layout;
        dropHint.style.display = 'none';
        dropHint.style.pointerEvents = 'none';
        // 拖拽结束，恢复 webview/iframe 的指针事件
        if (this.media?.style) this.media.style.pointerEvents = 'auto';
    };

    private bindDropHint(): void {
        const { dropHint } = this.layout;

        dropHint.addEventListener('dragover', (e: DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
        });

        dropHint.addEventListener('drop', async (e: DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
            const blockId = this.activeDragId;
            const draggedText = this.activeDragText;
            const meta = this.activeDragMeta;
            this.hideDrop();
            this.activeDragId = null;
            this.activeDragText = '';
            this.activeDragMeta = null;
            if (!blockId) return;

            // 拖的是选区就发选区；拖整块默认只发一行 meta 引用（正文交给 DSH 自己取）
            let textToInsert = draggedText;
            let label = '已插入选中文本';
            if (!textToInsert) {
                if (this.cfg.blockDragPayload === 'markdown') {
                    showMessage('正在获取块内容...', 1500, 'info');
                    try {
                        textToInsert = await this.deps.fetchBlockContent(blockId);
                    } catch {
                        textToInsert = blockId; // 降级为块 ID
                    }
                    label = '块内容已插入';
                } else {
                    // meta 在 dragstart 就取好了，drop 时同步出结果，不多一次网络往返
                    textToInsert = formatBlockReference(meta, this.cfg.blockRefTemplate) || blockId;
                    label = '块引用已插入';
                }
            }

            if (this.deps.useWebview && this.media) {
                const result = await injectTextToWebview(this.media, textToInsert, e.clientX, e.clientY);
                if (result === 'ok') {
                    showMessage(label, 1500, 'info');
                } else {
                    this.deps.copyToClipboard(textToInsert);
                    showMessage('未找到输入框，已复制到剪贴板', 3000, 'info');
                }
            } else {
                this.deps.copyToClipboard(textToInsert);
                showMessage('已复制到剪贴板，在 DSH 输入框粘贴即可', 3000, 'info');
            }
        });
    }

    private onDragStart = (e: DragEvent): void => {
        const target = e.target;
        const blockEl = target instanceof Element ? target.closest('[data-node-id]') : null;
        // meta 与块 ID 一起在 dragstart 定下来；drop 之后选区/DOM 都可能已经变了
        let meta = readBlockMeta(blockEl, this.deps.currentDocId());
        const id = meta?.id
            ?? this.deps.blockIdFromElement(target)
            ?? this.deps.blockIdFromTransfer(e.dataTransfer);
        if (meta && id && meta.id !== id) meta = null;
        // 从块标 / 图片手柄起拖时，拖动目标可能在块元素之外（gutter 是覆盖层），
        // 这时按 dataTransfer 里的 ID 回查一次，避免退化成光秃秃一个 ID
        if (!meta && id) {
            try { meta = readBlockMeta(document.querySelector(`[data-node-id="${id}"]`), this.deps.currentDocId()); } catch { meta = null; }
        }
        if (!id || !e.dataTransfer) {
            this.activeDragId = null;
            this.activeDragText = '';
            this.activeDragMeta = null;
            return;
        }
        this.activeDragId = id;
        this.activeDragMeta = meta && meta.id === id ? meta : null;
        // 先取选区再写 dataTransfer，避免任何顺序上的意外
        this.activeDragText = captureSelectedText(window.getSelection(), target);
        try {
            e.dataTransfer.setData('text/plain', id);
            e.dataTransfer.setData(BLOCK_ID_TEXT_TYPE, id);
        } catch { /* ignore */ }
        // 拖拽期间禁用 webview/iframe 的指针事件
        // Electron webview 是独立嵌入窗口，z-index 无效，必须用 pointer-events:none
        // 才能让外层 DOM 接收到 dragenter/drop 事件
        if (this.media?.style) this.media.style.pointerEvents = 'none';
    };

    private onDragEnd = (): void => {
        this.activeDragId = null;
        this.activeDragText = '';
        this.activeDragMeta = null;
        this.hideDrop();
        // hideDrop 内已恢复 pointer-events
    };

    private onDragEnter = (): void => {
        if (!this.activeDragId) return;
        this.dragDepth++;
        this.showDrop();
    };

    private onDragLeave = (): void => {
        if (!this.activeDragId) return;
        this.dragDepth = Math.max(0, this.dragDepth - 1);
        if (this.dragDepth === 0) this.hideDrop();
    };

    private onDrop = (): void => {
        this.hideDrop();
        this.activeDragId = null;
        this.activeDragText = '';
        this.activeDragMeta = null;
    };

    private bindGlobalDrag(): void {
        document.addEventListener('dragstart', this.onDragStart, false);
        document.addEventListener('dragend', this.onDragEnd, true);
        const { mediaContainer } = this.layout;
        mediaContainer.addEventListener('dragenter', this.onDragEnter);
        mediaContainer.addEventListener('dragleave', this.onDragLeave);
        mediaContainer.addEventListener('drop', this.onDrop);
    }

    // ===== 媒体元素（webview / iframe）=====

    /**
     * 每 3 秒直接尝试重建媒体元素（由 webview/iframe 自身的 did-fail-load/onerror 处理失败），
     * 不再从父窗口发 fetch 探活，避免 ERR_CONNECTION_REFUSED 控制台噪音。
     */
    private startRetry(targetUrl: string): void {
        if (this.retryTimer || this.retrying) return;
        this.retrying = true;
        this.retryTimer = setInterval(() => {
            if (this.hasLoaded || targetUrl !== this.currentTarget) {
                this.stopRetry();
                return;
            }
            this.createMedia();
        }, 3000);
    }

    private stopRetry(): void {
        if (this.retryTimer) {
            clearInterval(this.retryTimer);
            this.retryTimer = null;
        }
        this.retrying = false;
    }

    /** 没有地址时的轮询：记录一出现就建媒体（DSH 后启动能自愈） */
    private startEndpointWatch(): void {
        if (this.endpointTimer) return;
        this.endpointTimer = setInterval(() => {
            if (this.media) { this.stopEndpointWatch(); return; }
            if (this.getEndpoint().kind === 'ready') {
                this.stopEndpointWatch();
                this.createMedia();
            }
        }, 3000);
    }

    private stopEndpointWatch(): void {
        if (this.endpointTimer) {
            clearInterval(this.endpointTimer);
            this.endpointTimer = null;
        }
    }

    private addDragListeners(el: Element): void {
        el.addEventListener('dragenter', this.onDragEnter);
        el.addEventListener('dragleave', this.onDragLeave);
        el.addEventListener('drop', this.onDrop);
    }

    private removeDragListeners(el: Element): void {
        el.removeEventListener('dragenter', this.onDragEnter);
        el.removeEventListener('dragleave', this.onDragLeave);
        el.removeEventListener('drop', this.onDrop);
    }

    private destroyMedia(): void {
        if (!this.media) return;
        this.removeDragListeners(this.media);
        // iframe 重置 src；webview 不能设置 about:blank（Electron 异步 IPC 会抛 ERR_FAILED）
        if (!this.deps.useWebview) {
            try { (this.media as HTMLIFrameElement).src = 'about:blank'; } catch { /* ignore */ }
        } else {
            try { this.media.stop?.(); } catch { /* ignore */ }
        }
        this.media.remove();
        this.media = null;
    }

    private createMedia = (): void => {
        if (this.media) return;
        this.authGated = false;

        const endpoint = this.getEndpoint();
        if (endpoint.kind !== 'ready') {
            // 没有可用地址：不猜端口、不编 token，如实说明并轮询等待
            this.currentTarget = '';
            this.setOverlay('missing');
            this.startEndpointWatch();
            return;
        }

        const url = endpoint.url;
        this.currentTarget = url;
        this.stopEndpointWatch();
        this.setOverlay('waiting');

        // 直接创建媒体元素；加载失败由 did-fail-load/onerror/loadTimeout 处理
        // （不再做 checkAvailable 前置预检，避免多余的 favicon 请求）
        // 加载失败的统一处理：先销毁媒体元素再显示等待界面。
        // webview 是 Electron OS 级嵌入窗口，任何 HTML 覆盖层都会被它遮挡，
        // 必须先 destroyMedia() 把它从 DOM 移除，setOverlay('waiting') 才可见。
        let loaded = false;

        const onFail = () => {
            this.clearTimer('loadTimeout');
            this.hasLoaded = false;
            this.destroyMedia();
            this.setOverlay('waiting');
            this.startRetry(url);
        };

        const onLoadSuccess = () => {
            loaded = true;
            this.hasLoaded = true;
            this.clearTimer('loadTimeout');
            this.stopRetry();
            // 页面加载成功不等于可用：DSH 未认证时会返回 401 正文，
            // 这里再探一次内容，命中就切到可操作面板
            void this.settleLoaded();
        };

        const { mediaContainer } = this.layout;

        if (this.deps.useWebview) {
            const wv = document.createElement('webview') as any;
            wv.src = url;
            wv.style.cssText =
                'position:absolute;top:0;left:0;right:0;bottom:0;border:none;z-index:0;';
            wv.setAttribute('allowpopups', '');

            wv.addEventListener('did-finish-load', onLoadSuccess);
            wv.addEventListener('did-fail-load', (e: any) => {
                if (e.errorCode === -3) return; // ERR_ABORTED，忽略
                onFail();
            });
            this.addDragListeners(wv);
            this.media = wv;
            mediaContainer.appendChild(wv);

            this.loadTimeout = setTimeout(() => {
                if (!loaded && this.media) onFail();
            }, 8000);
        } else {
            const fr = document.createElement('iframe');
            fr.src = url;
            fr.style.cssText =
                'position:absolute;top:0;left:0;right:0;bottom:0;border:none;' +
                'pointer-events:auto;z-index:0;';
            fr.setAttribute('allow', 'clipboard-read; clipboard-write');

            fr.onload = onLoadSuccess;
            fr.onerror = () => onFail();
            this.addDragListeners(fr);
            this.media = fr;
            mediaContainer.appendChild(fr);

            this.loadTimeout = setTimeout(() => {
                if (!loaded && this.media) onFail();
            }, 5000);
        }
    };

    // ===== Resize / 边缘拖动 =====

    /**
     * dock 尺寸变化或边缘拖动期间，临时禁用 media 的指针事件，
     * 否则 webview/iframe 会吞掉 mousemove，导致拖动卡顿。
     */
    private suspendMediaPointer(): void {
        if (this.media?.style) this.media.style.pointerEvents = 'none';
        this.clearTimer('resizeTimer');
        this.resizeTimer = setTimeout(() => {
            this.resizeTimer = null;
            if (this.media?.style) this.media.style.pointerEvents = 'auto';
        }, 200);
    }

    private bindResize(): void {
        this.ro = new ResizeObserver(() => this.suspendMediaPointer());
        this.ro.observe(this.dockEl);
    }

    private onMouseUp = (): void => {
        if (!this.edgeDrag) return;
        this.edgeDrag = false;
        this.suspendMediaPointer();
    };

    private bindEdgeDrag(): void {
        this.dockEl.addEventListener('mousedown', (e: MouseEvent) => {
            const r = this.dockEl.getBoundingClientRect();
            const th = 5;
            if (e.clientX <= r.left + th || e.clientX >= r.right - th ||
                e.clientY <= r.top + th  || e.clientY >= r.bottom - th) {
                this.edgeDrag = true;
                if (this.media?.style) this.media.style.pointerEvents = 'none';
            }
        });
        document.addEventListener('mouseup', this.onMouseUp);
    }
}
