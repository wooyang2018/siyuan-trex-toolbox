/**
 * Dock 布局 DOM 构建（无状态，纯构建）
 *
 * 职责：创建并返回 dock 所需的全部 DOM 元素。
 * 不修改任何状态，不 append 到 document，不绑定事件。
 */

export interface DockLayout {
    mediaContainer: HTMLDivElement;
    dropHint: HTMLDivElement;
    /**
     * 未就绪占位（等待 / 未获取地址 / 需要登录共用）。
     * 标题、提示与按钮显隐由 `applyPlaceholder` 按状态写入。
     */
    placeholderEl: HTMLDivElement;
    placeholderTitleEl: HTMLDivElement;
    placeholderHintEl: HTMLDivElement;
    browserOpenBtn: HTMLButtonElement;
}

export function buildDockLayout(useWebview: boolean): DockLayout {
    // 占位层基础定位样式
    const overlayBase =
        'position:absolute;top:0;left:0;width:100%;height:100%;' +
        'flex-direction:column;align-items:center;justify-content:center;padding:20px;' +
        'text-align:center;color:var(--b3-theme-on-surface);' +
        'background-color:var(--b3-theme-background);z-index:';

    // 占位 SVG 图标（info 圆圈）
    const infoIcon =
        `<svg style="width:48px;height:48px;margin-bottom:16px;opacity:0.6;"` +
        ` viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">` +
        `<circle cx="12" cy="12" r="10"/>` +
        `<line x1="12" y1="8" x2="12" y2="12"/>` +
        `<line x1="12" y1="16" x2="12.01" y2="16"/>` +
        `</svg>`;

    // ── 媒体容器 ──
    const mediaContainer = document.createElement('div');
    mediaContainer.style.cssText = 'flex:1;position:relative;overflow:hidden;min-height:0;';

    // ── 拖拽覆盖层 ──
    const dropHint = document.createElement('div');
    dropHint.style.cssText =
        'display:none;position:absolute;inset:0;pointer-events:none;z-index:12;' +
        'border:2px dashed var(--b3-theme-primary);border-radius:4px;' +
        'background:color-mix(in srgb, var(--b3-theme-primary) 10%, transparent);' +
        'color:var(--b3-theme-primary);font-size:13px;font-weight:500;' +
        'flex-direction:column;align-items:center;justify-content:center;' +
        'text-align:center;gap:6px;padding:16px;box-sizing:border-box;';
    dropHint.innerHTML = useWebview
        ? `<span style="font-size:22px;">⌨️</span>
           <span>松开鼠标，将选中文本或块引用插入光标处</span>
           <span style="font-size:11px;opacity:0.7;">（桌面端直接注入，无需粘贴）</span>`
        : `<span style="font-size:22px;">📋</span>
           <span>松开鼠标，选中文本或块引用将复制到剪贴板</span>
           <span style="font-size:11px;opacity:0.7;">在 AI 输入框中 Ctrl+V 粘贴即可</span>`;

    // ── 未就绪占位（z-index:10，低于拖拽覆盖层）──
    // 只有图标、单行标题、单行提示；仅「需要登录」额外挂一个按钮。
    const placeholderEl = document.createElement('div');
    placeholderEl.style.cssText = 'display:none;' + overlayBase + '10;';
    placeholderEl.innerHTML = infoIcon +
        `<div class="dsh-placeholder-title" style="font-size:15px;font-weight:500;margin-bottom:6px;line-height:1.4;"></div>` +
        `<div class="dsh-placeholder-hint" style="font-size:12px;opacity:0.7;line-height:1.7;max-width:340px;"></div>`;

    const placeholderTitleEl = placeholderEl.querySelector<HTMLDivElement>('.dsh-placeholder-title')!;
    const placeholderHintEl = placeholderEl.querySelector<HTMLDivElement>('.dsh-placeholder-hint')!;

    const browserOpenBtn = document.createElement('button');
    browserOpenBtn.className = 'b3-button b3-button--outline';
    browserOpenBtn.style.cssText = 'margin-top:14px;padding:4px 14px;height:28px;cursor:pointer;opacity:0.75;display:none;';
    browserOpenBtn.textContent = '先用浏览器打开';

    // 按钮挂在占位内部，随占位一起居中；显隐由 applyPlaceholder 按状态控制
    placeholderEl.appendChild(browserOpenBtn);
    mediaContainer.append(placeholderEl, dropHint);

    return {
        mediaContainer, dropHint,
        placeholderEl, placeholderTitleEl, placeholderHintEl, browserOpenBtn,
    };
}
