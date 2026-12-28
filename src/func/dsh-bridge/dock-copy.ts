/**
 * DSH 侧栏未就绪占位的文案与状态应用。
 *
 * 三种未就绪状态（等待 / 未获取地址 / 需要登录）共用同一个占位：
 * 图标 + 单行标题 + 单行提示（仅「需要登录」多一个按钮）。
 * 这里保持纯函数，不碰 DOM 细节，可以用 Node 原生 type stripping 直接单测。
 *
 * 注意事项：
 * - 文案只描述用户此刻能理解的事实，不提 token、cookie、记录文件、设置入口等
 *   实现细节；那些进设置页与「复制诊断信息」。
 * - 标题/提示一律走 `textContent` 写入（由调用方承接），不再拼 innerHTML。
 */

/** 未就绪占位覆盖的 dock 状态；`media` 表示页面可用、占位隐藏。 */
export type DockOverlayState = 'waiting' | 'missing' | 'auth' | 'media';

/** 真正会显示占位的三种状态。 */
export type PlaceholderState = Exclude<DockOverlayState, 'media'>;

export interface PlaceholderCopy {
    /** 单行标题：当前处于什么情况 */
    readonly title: string;
    /** 单行提示：用户接下来可以怎么做 */
    readonly hint: string;
    /** 是否显示「先用浏览器打开」按钮 */
    readonly showBrowserButton: boolean;
}

/** 三态文案的唯一来源。 */
export function placeholderCopy(state: PlaceholderState): PlaceholderCopy {
    switch (state) {
        case 'waiting':
            return {
                title: '正在连接 DeepSeek Harness…',
                hint: '连接就绪后会自动打开。',
                showBrowserButton: false,
            };
        case 'missing':
            return {
                title: '尚未获取 DeepSeek Harness 地址',
                hint: '请确认 DeepSeek Harness 正在运行并已接入本插件。',
                showBrowserButton: false,
            };
        case 'auth':
            return {
                title: '需要登录 DeepSeek Harness',
                hint: '请先用浏览器打开完成登录，再回到这里。',
                showBrowserButton: true,
            };
    }
}

/** `applyPlaceholder` 需要的最小元素表面，便于用普通对象做单测替身。 */
export interface PlaceholderTargets {
    readonly root: { readonly style: { display: string } };
    readonly title: { textContent: string | null };
    readonly hint: { textContent: string | null };
    readonly browserButton: { readonly style: { display: string } };
}

/**
 * 把状态写到共享占位上：
 * - `media`：整体隐藏，不动文案；
 * - 其余状态：写入该状态的标题/提示，并按 `showBrowserButton` 决定按钮显隐。
 */
export function applyPlaceholder(targets: PlaceholderTargets, state: DockOverlayState): void {
    if (state === 'media') {
        targets.root.style.display = 'none';
        return;
    }
    const copy = placeholderCopy(state);
    targets.title.textContent = copy.title;
    targets.hint.textContent = copy.hint;
    targets.browserButton.style.display = copy.showBrowserButton ? '' : 'none';
    targets.root.style.display = 'flex';
}
