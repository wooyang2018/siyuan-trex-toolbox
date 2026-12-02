/**
 * AI 侧边栏（DSH Bridge）的设置面板
 *
 * 从 `index.tsx` 拆出来，只通过 props 拿运行时依赖（配置对象、持久化函数、
 * DSH 接入所需的路径与探测），不反向 import 模块状态，避免循环依赖。
 *
 * 排版跟随「番茄钟 / WebSocket」两页的设置行（左侧标签 + 灰色说明，右侧控件），
 * 不自绘卡片。接入区压成一行状态：细节进「⋯」菜单与「复制诊断信息」。
 */
import { Show, createMemo, createSignal, onMount, type JSX } from 'solid-js';
import { Menu, confirm, showMessage } from 'siyuan';

import Form from '@/libs/components/Form';
import { SelectInput } from '@/libs/components/Elements';
import type { BlockDragPayload, DockConfig } from './dock-controller';
import type { DshEndpoint } from './dsh-token';
import { DEFAULT_BLOCK_REF_TEMPLATE } from './block-payload';
import {
    BUNDLE_PACKAGE,
    detectBundleDrift,
    detectRunning,
    detectState,
    installToDsh,
    probeExecutable,
    uninstallFromDsh,
    updateInstalledBundle,
    type BootstrapOptions,
    type BundleDrift,
    type DshLiveness,
    type DshState,
    type ExecutableProbe,
} from './dsh-bootstrap';
import {
    shortenError,
    summarizeBootstrap,
    type BadgeTone,
    type BlockedAction,
    type PrimaryMode,
} from './bootstrap-summary';

export interface SettingsPanelProps {
    config: DockConfig;
    saveConfig: () => void | Promise<void>;
    getAppPath: () => string;
    setAppPath: (value: string) => void;
    /** 组装 bootstrap 参数；拿不到时返回 null（非桌面端或定位失败） */
    bootstrapOptions: () => BootstrapOptions | null;
    /** 当前 DSH 地址状态，只读展示 */
    endpoint: () => DshEndpoint;
}

// =====================================================================
// 拖拽载荷
// =====================================================================

interface DragPayloadSectionProps {
    config: DockConfig;
    saveConfig: () => void | Promise<void>;
}

/**
 * 拖整块时插什么。
 *
 * 默认只发一行 meta 引用：正文由 DSH 会话里的 `mcp__siyuan__*` 工具自己取，
 * 比把整块 Markdown 塞进输入框更省 token，也不会把排版噪音带进对话。
 */
function DragPayloadSection(props: DragPayloadSectionProps): JSX.Element {
    const [payload, setPayload] = createSignal<BlockDragPayload>(props.config.blockDragPayload);
    const [template, setTemplate] = createSignal(props.config.blockRefTemplate);

    const changePayload = (value: string) => {
        const next: BlockDragPayload = value === 'markdown' ? 'markdown' : 'meta';
        setPayload(next);
        props.config.blockDragPayload = next;
        void props.saveConfig();
    };

    const changeTemplate = (value: string) => {
        setTemplate(value);
        props.config.blockRefTemplate = value;
        void props.saveConfig();
    };

    return (
        <Form.Wrap
            title="拖拽载荷"
            description="拖整块进侧栏时插入什么。模板支持 <code>{id}</code> <code>{type}</code> <code>{doc}</code> <code>{anchor}</code>；缺 <code>doc</code>/<code>anchor</code> 时整段属性会省略。拖选中文字始终只发选中的文字。"
            direction="row"
        >
            <div style={{ display: 'flex', gap: '8px', 'align-items': 'center', 'flex-wrap': 'wrap' }}>
                <span style={{ 'font-size': '12px', opacity: '0.8' }}>拖块：</span>
                <SelectInput
                    value={payload()}
                    options={{ meta: '只发块引用（推荐）', markdown: '发整块 Markdown' }}
                    style={{ width: '220px' }}
                    changed={changePayload}
                />
            </div>
            <Show when={payload() === 'meta'}>
                <Form.Input type="textinput" key="dsh-block-ref-template"
                    value={template()} placeholder={DEFAULT_BLOCK_REF_TEMPLATE}
                    style={{ width: '100%', 'margin-top': '8px' }} fn_size={false}
                    changed={changeTemplate} />
            </Show>
        </Form.Wrap>
    );
}

// =====================================================================
// DSH 接入
// =====================================================================

interface BootstrapSectionProps {
    getAppPath: () => string;
    setAppPath: (value: string) => void;
    options: () => BootstrapOptions | null;
    endpoint: () => DshEndpoint;
}

/** ISO 时间 → 本地时分秒；看不懂就原样显示 */
const formatStamp = (value: string): string => {
    if (!value) return '写入时间未知';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleTimeString('zh-CN', { hour12: false });
};

const CONTROL_STYLE = {
    padding: '0 10px', height: '26px', 'font-size': '12px', 'min-height': '0',
} as const;

const TONE_COLOR: Record<BadgeTone, string> = {
    ok: 'var(--b3-theme-success, #3a9d5d)',
    warn: 'var(--b3-theme-warning, #d9a007)',
    muted: 'var(--b3-theme-on-surface-light, #888)',
    error: 'var(--b3-theme-error)',
};

/** 说明文字走 innerHTML，用户可见值要先转义 */
const escapeHtml = (value: string): string =>
    (value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

/**
 * 接入区只有一行：状态点 + 一句话 + 主按钮 + 「⋯」。
 *
 * - 一句话由 `summarizeBootstrap` 给出，只写当前状态相关的事实；
 * - 失败 / 被 DSH 运行拦下时，同一行说明里多一行红字，不新增行；
 * - 重新检测、复制诊断信息、指定程序、撤销接入都收进「⋯」菜单；
 * - 路径输入行只在探测不到程序、或用户从菜单打开时出现。
 */
function DshBootstrapSection(props: BootstrapSectionProps): JSX.Element {
    const [state, setState] = createSignal<DshState>({ kind: 'unknown', reason: '检测中…' });
    const [alive, setAlive] = createSignal<DshLiveness | null>(null);
    const [exe, setExe] = createSignal<ExecutableProbe | null>(null);
    const [drift, setDrift] = createSignal<BundleDrift | null>(null);
    const [running, setRunning] = createSignal(false);
    const [blocked, setBlocked] = createSignal<BlockedAction | null>(null);
    const [lastError, setLastError] = createSignal('');
    const [lastSteps, setLastSteps] = createSignal<string[]>([]);
    const [appPath, setAppPath] = createSignal(props.getAppPath());
    const [editingPath, setEditingPath] = createSignal(false);

    const view = createMemo(() => summarizeBootstrap({
        state: state(),
        alive: alive(),
        drift: drift(),
        exe: exe(),
        appPath: appPath(),
        running: running(),
        blocked: blocked(),
        lastError: lastError(),
    }));

    const description = (): string => {
        const current = view();
        const summary = escapeHtml(current.summary);
        return current.alert
            ? `${summary}<div style="color: var(--b3-theme-error); margin-top: 2px;">${escapeHtml(current.alert)}</div>`
            : summary;
    };

    const refresh = () => {
        const options = props.options();
        if (!options) {
            setState({ kind: 'unknown', reason: '无法定位插件目录（非桌面端或缺少 Node 能力）' });
            setAlive(null);
            return;
        }
        try {
            setState(detectState(options));
        } catch (error) {
            setState({ kind: 'unknown', reason: String(error) });
        }
        try {
            setExe(probeExecutable(options));
        } catch {
            setExe({ path: null, verified: false, candidates: [] });
        }
        try {
            setDrift(detectBundleDrift(options));
        } catch {
            setDrift(null);
        }
        // 存活探测是异步的，单独一轮，不阻塞状态行
        detectRunning(options).then(setAlive).catch(() => setAlive(null));
    };

    /** 手输路径时的防抖定时器：输入过程中不要每敲一个键就探测一遍 */
    let pathTimer: number | undefined;

    onMount(refresh);

    const start = async (mode: PrimaryMode, assumeClosed = false) => {
        if (mode === 'retry') { refresh(); return; }
        if (mode === 'none') return;

        const options = props.options();
        if (!options) {
            showMessage('无法定位插件目录，请在桌面端使用', 3000, 'error');
            return;
        }

        setBlocked(null);
        setLastError('');
        setLastSteps([]);
        setRunning(true);
        // spawnSync 会阻塞渲染进程：先让「执行中」这一帧画出来
        await new Promise((resolve) => setTimeout(resolve, 60));

        const merged: BootstrapOptions = {
            ...options,
            assumeClosed,
            onStep: (step) => setLastSteps((prev) => [...prev, step]),
        };

        try {
            const result = await (
                mode === 'update'
                    ? updateInstalledBundle(merged)
                    : mode === 'install' ? installToDsh(merged) : uninstallFromDsh(merged)
            );
            if (result.ok) {
                showMessage(result.message, 5000, 'info');
            } else if (/请先退出/.test(result.message)) {
                // 被拦下不算失败：就地换成「我已退出，继续」，不弹错误。
                // mode 必须原样带回 —— 早期这里写成「不是 install 就按 uninstall」，
                // 于是「更新 bundle」被拦后点「继续」会去撤销接入。
                setBlocked({ message: result.message, mode });
            } else {
                setLastError(result.message);
                showMessage(shortenError(result.message), 6000, 'error');
            }
        } catch (error) {
            setLastError(`执行失败：${String(error)}`);
            showMessage(`执行失败：${String(error)}`, 6000, 'error');
        } finally {
            setRunning(false);
            refresh();
        }
    };

    const diagnosticsText = (): string => {
        const current = state();
        const endpoint = props.endpoint();
        const liveness = alive();
        const bundle = drift();
        const probe = exe();
        const lines = [
            `summary: ${view().summary}`,
            `state: ${current.kind}${current.kind === 'unknown' ? ` (${current.reason})` : ''}`,
        ];
        if (current.kind !== 'unknown') {
            lines.push(
                `profile: ${current.target.profile} (${current.target.profileDir})`,
                `dependency: ${current.status.specifier ?? '(none)'}`,
                `resolved: ${current.status.resolvedDir ?? '(none)'}`,
                `staged: ${current.target.staged}`,
            );
        }
        lines.push(
            `endpoint: ${endpoint.kind === 'ready' ? `${endpoint.url} @ ${formatStamp(endpoint.writtenAt)}` : endpoint.reason}`,
            `liveness: ${liveness ? `${liveness.running ? 'running' : 'stopped'} · ${liveness.reason}` : '(probing)'}`,
            bundle
                ? `bundle: available=${bundle.available} changed=${bundle.changed} source=${bundle.sourceVersion || '-'} installed=${bundle.installedVersion || '-'} files=${bundle.files}${bundle.reason ? ` (${bundle.reason})` : ''}`
                : 'bundle: (unavailable)',
            `executable: ${appPath().trim() ? `${appPath().trim()} (manual)` : probe?.path ?? '(not found)'}${probe?.verified ? ' · verified' : ''}`,
            `candidates: ${(probe?.candidates ?? []).join(' | ') || '(none)'}`,
        );
        if (blocked()) lines.push(`blocked: ${blocked()!.message}`);
        if (lastError()) lines.push(`last error: ${lastError()}`);
        if (lastSteps().length) lines.push(`steps: ${lastSteps().join(' → ')}`);
        return lines.join('\n');
    };

    const copyDiagnostics = () => {
        const writing = navigator.clipboard?.writeText(diagnosticsText());
        if (writing && typeof writing.then === 'function') {
            writing.then(
                () => showMessage('诊断信息已复制', 2000, 'info'),
                () => showMessage('复制失败', 2000, 'error'),
            );
        } else {
            showMessage('当前环境不支持剪贴板', 2000, 'error');
        }
    };

    const isInstalled = (): boolean => {
        const current = state();
        return current.kind === 'installed' || current.kind === 'registered-only';
    };

    const confirmUninstall = () => {
        const current = state();
        const profile = current.kind === 'unknown' ? '' : `「${current.target.profile}」`;
        confirm(
            '撤销接入 DSH',
            `从 profile${profile} 移除 ${BUNDLE_PACKAGE} 的依赖与注册，并删除暂存副本。<br>不会改动你自己的 checkout。需要先退出 DeepSeek Harness。`,
            () => void start('uninstall'),
        );
    };

    /**
     * 打开「⋯」菜单。
     *
     * 两个约束来自实测（宿主的全局点击处理器会干掉刚打开的菜单）：
     *   1. 触发元素必须带 `data-menu="true"`。思源在 document 层有一个「点菜单外部
     *      就关菜单」的处理器，它对 `data-menu="true"` 的元素放行；不标记的话，本次
     *      点击会紧接着把菜单 remove 掉，表现为「点了没反应」。
     *   2. 再显式 stopPropagation，避免同一次点击继续冒泡到 window 上的其他关闭逻辑。
     */
    const openMore = (event: MouseEvent) => {
        if (running()) return;
        event.stopPropagation();
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
        const menu = new Menu('dsh-bootstrap-more');
        menu.addItem({ icon: 'iconRefresh', label: '重新检测', click: () => refresh() });
        menu.addItem({ icon: 'iconCopy', label: '复制诊断信息', click: () => copyDiagnostics() });
        menu.addItem({
            icon: 'iconEdit',
            label: editingPath() ? '收起程序路径' : '指定 DSH 程序…',
            click: () => setEditingPath(!editingPath()),
        });
        menu.addSeparator();
        menu.addItem({
            icon: 'iconTrashcan',
            label: '撤销接入…',
            disabled: !isInstalled(),
            click: () => confirmUninstall(),
        });
        menu.open({ x: rect.right, y: rect.bottom + 4, isLeft: true });
    };

    const showPathRow = () => view().needsPath || editingPath();

    return (
        <>
            <Form.Wrap title="DSH 接入" description={description()}>
                <div style={{ display: 'flex', gap: '8px', 'align-items': 'center', 'justify-content': 'flex-end' }}>
                    <span style={{ color: TONE_COLOR[view().badge.tone], 'white-space': 'nowrap', 'font-size': '12px' }}>
                        ● {view().badge.label}
                    </span>
                    <button class="b3-button" style={CONTROL_STYLE}
                        disabled={running() || view().primary.mode === 'none'}
                        onClick={() => void start(view().primary.mode, view().primary.assumeClosed)}>
                        {view().primary.label}
                    </button>
                    {/* data-menu="true" 是宿主的豁免标记：没有它，本次点击会被
                        document 层的「点外部关菜单」处理器立刻把菜单清掉 */}
                    <button class="b3-button b3-button--outline" style={{ ...CONTROL_STYLE, padding: '0 8px' }}
                        data-menu="true"
                        aria-label="更多" title="更多"
                        disabled={running()}
                        onClick={openMore}>⋯</button>
                </div>
            </Form.Wrap>

            <Show when={showPathRow()}>
                <Form.Wrap title="DSH 程序" description="自动探测不到时，手动指定 DeepSeek Harness.exe">
                    <div style={{ display: 'flex', gap: '8px', 'align-items': 'center' }}>
                        {/* 不用 Form.Input：它是受控组件，每次 refresh 都会把 value 写回去，
                            实测会打断输入（光标回跳，拼出 "D:\deD:\deepseek…"）。
                            这里让输入框自己管理值，只在停手后探测一次。 */}
                        {/* 受控值 + 防抖探测：受控写回本身在真实按键下没问题
                            （实测 A→AB→ABC 正常），真正的毛病是「每敲一个键就 refresh」——
                            一次输入会打出上万次同步 IPC，卡住渲染进程。 */}
                        <input
                            class="b3-text-field"
                            type="text"
                            id="dsh-app-path"
                            placeholder="例如 D:\deepseek-harness\DeepSeek Harness.exe"
                            style={{ width: '320px' }}
                            value={appPath() || exe()?.path || ''}
                            onInput={(event) => {
                                const value = event.currentTarget.value;
                                setAppPath(value);
                                props.setAppPath(value);
                                // 等用户停手再探测，别在每次按键后跑一遍探测
                                if (pathTimer !== undefined) window.clearTimeout(pathTimer);
                                pathTimer = window.setTimeout(() => {
                                    pathTimer = undefined;
                                    refresh();
                                }, 350);
                            }}
                        />
                        <Show when={!view().needsPath}>
                            <button class="b3-button b3-button--text" style={CONTROL_STYLE}
                                onClick={() => setEditingPath(false)}>收起</button>
                        </Show>
                    </div>
                </Form.Wrap>
            </Show>
        </>
    );
}

// =====================================================================
// 主面板
// =====================================================================

export function DshBridgeSettingPanel(props: SettingsPanelProps): JSX.Element {
    return (
        <>
            <DragPayloadSection config={props.config} saveConfig={props.saveConfig} />
            <DshBootstrapSection
                getAppPath={props.getAppPath}
                setAppPath={props.setAppPath}
                options={props.bootstrapOptions}
                endpoint={props.endpoint} />
        </>
    );
}
