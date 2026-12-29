/**
 * 「DSH 接入」区：一行状态 + 常驻的「DSH 程序」行。
 *
 * 布局约束（改之前先读）：
 * - 状态点、一句话、主按钮、「⋯」共处一行；细节进「⋯」菜单与「复制诊断信息」；
 * - 失败或被 DSH 运行拦下时，同一行的说明里多一行红字，**不新增行**；
 * - 「DSH 程序」行**常驻**，只读展示当前用的程序：不允许手填，路径只能来自
 *   系统文件选择器或自动探测。菜单只放动作，不放「显隐」（曾经把「指定 DSH
 *   程序」折叠进「⋯」，用户找不到它）。
 *
 * 这个文件只负责呈现与交互；「当前是什么状态、主按钮该叫什么」的判断全在
 * `bootstrap-summary.ts` 的纯函数里，那边有单测。
 */
import { Show, createMemo, createSignal, onMount, type JSX } from 'solid-js';
import { Menu, confirm, showMessage } from 'siyuan';

import Form from '@/libs/components/Form';
import type { DshEndpoint } from '../dsh-token';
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
} from '../dsh-bootstrap';
import {
    shortenError,
    summarizeBootstrap,
    type BlockedAction,
    type PrimaryMode,
} from '../bootstrap-summary';
import { dialogStartPath, pickAppExecutable } from '../app-picker';
import { buildDiagnostics } from './diagnostics';
import { CONTROL_STYLE, TONE_COLOR, escapeHtml } from './shared';

export interface BootstrapSectionProps {
    getAppPath: () => string;
    setAppPath: (value: string) => void;
    options: () => BootstrapOptions | null;
    endpoint: () => DshEndpoint;
}

/** 只用来把「选程序…」的对话框开在合适位置、以及挑选合适的文案 */
const hostPlatform = (): string => {
    try {
        return typeof process !== 'undefined' ? (process.platform ?? '') : '';
    } catch {
        return '';
    }
};

/** 只有思源桌面端（Electron 渲染进程）能打开系统文件选择器 */
const canBrowse = (): boolean => typeof (window as any)?.require === 'function';

export function DshBootstrapSection(props: BootstrapSectionProps): JSX.Element {
    const [state, setState] = createSignal<DshState>({ kind: 'unknown', reason: '检测中…' });
    const [alive, setAlive] = createSignal<DshLiveness | null>(null);
    const [exe, setExe] = createSignal<ExecutableProbe | null>(null);
    const [drift, setDrift] = createSignal<BundleDrift | null>(null);
    const [running, setRunning] = createSignal(false);
    const [blocked, setBlocked] = createSignal<BlockedAction | null>(null);
    const [lastError, setLastError] = createSignal('');
    const [lastSteps, setLastSteps] = createSignal<string[]>([]);
    const [appPath, setAppPath] = createSignal(props.getAppPath());
    const [picking, setPicking] = createSignal(false);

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

    /** 说明文字走 innerHTML，所以摘要与红字都要转义 */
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
            setExe(null);
            setDrift(null);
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

    const copyDiagnostics = () => {
        const text = buildDiagnostics({
            summary: view().summary,
            state: state(),
            endpoint: props.endpoint(),
            alive: alive(),
            drift: drift(),
            exe: exe(),
            appPath: appPath(),
            blocked: blocked(),
            lastError: lastError(),
            lastSteps: lastSteps(),
        });
        const writing = navigator.clipboard?.writeText(text);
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
            `从 profile${profile} 移除 ${BUNDLE_PACKAGE} 的依赖与注册，并删除暂存副本。<br>不会改动你自己的 checkout。需要先退出 DeepSeek Harness（安装与更新不需要退出）。`,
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
        menu.addSeparator();
        menu.addItem({
            icon: 'iconTrashcan',
            label: '撤销接入…',
            disabled: !isInstalled(),
            click: () => confirmUninstall(),
        });
        menu.open({ x: rect.right, y: rect.bottom + 4, isLeft: true });
    };

    /** 这一行展示的程序：用户选的优先，其次自动探测 */
    const shownPath = (): string => appPath().trim() || exe()?.path || '';

    /**
     * 这个路径到底能不能用。
     *
     * 必须显示出来：手填已经取消，用户选错文件时唯一的反馈入口就是这里
     * （摘要只会说「未找到 DSH 程序」，而那时 `appPath` 已经非空）。
     */
    const verdict = (): string => {
        if (!shownPath()) return '';
        const probe = exe();
        if (!probe?.path) return '找不到这个文件';
        return probe.verified ? '' : '未确认是 DSH 安装';
    };

    const hint = (): string => {
        const platform = hostPlatform();
        const target = platform === 'darwin'
            ? 'DeepSeek Harness.app'
            : platform === 'win32' ? 'DeepSeek Harness.exe' : 'DSH 程序';
        return `自动探测失败时点「选择程序…」，在系统对话框里选 ${target}`;
    };

    /** 用系统文件选择器指定程序；选完立刻探测并把结论说清楚 */
    const choose = async () => {
        if (running() || picking() || !canBrowse()) return;
        const options = props.options();
        if (!options) {
            showMessage('无法定位插件目录，请在桌面端使用', 3000, 'error');
            return;
        }

        setPicking(true);
        try {
            const result = await pickAppExecutable({
                platform: hostPlatform(),
                defaultPath: dialogStartPath(shownPath(), hostPlatform()),
            });
            if (result.kind === 'failed') {
                showMessage(result.reason, 4000, 'error');
                return;
            }
            if (!result.path) return; // 用户取消：什么都不改

            setAppPath(result.path);
            props.setAppPath(result.path);
            refresh();

            // 选择本身不写 profile，但「是不是 DSH 安装」要当场回答，
            // 否则用户要等到点「接入 DSH」失败才知道选错了
            const probe = probeExecutable({ ...options, appExecutable: result.path });
            if (!probe.path) {
                showMessage('已保存，但找不到这个文件，请重新选择', 5000, 'error');
            } else if (!probe.verified) {
                showMessage('已保存，但没在它旁边找到 resources/app.asar —— 可能不是 DSH 安装', 5000, 'info');
            }
        } finally {
            setPicking(false);
        }
    };

    /** 回到自动探测：清掉用户选的路径 */
    const useAutoDetect = () => {
        if (running()) return;
        setAppPath('');
        props.setAppPath('');
        refresh();
    };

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

            {/* 常驻行：路径只读展示，不允许手填（手填 = 用户自己拼绝对路径，
                macOS 上还得摸到 Contents/MacOS 下面，几乎必然出错） */}
            <Form.Wrap title="DSH 程序" description={hint()}>
                <div style={{ display: 'flex', gap: '8px', 'align-items': 'center', 'min-width': '0' }}>
                    <code
                        id="dsh-app-path"
                        class="fn__code"
                        title={shownPath() || '未指定'}
                        style={{
                            'max-width': '300px', overflow: 'hidden', 'text-overflow': 'ellipsis',
                            'white-space': 'nowrap', 'font-size': '12px',
                        }}>
                        {shownPath() || '未指定'}
                    </code>
                    <Show when={verdict()}>
                        <span style={{
                            'font-size': '12px', 'white-space': 'nowrap',
                            color: 'var(--b3-theme-warning, #d9a007)',
                        }}>{verdict()}</span>
                    </Show>
                    <button class="b3-button b3-button--outline" style={CONTROL_STYLE}
                        disabled={running() || picking() || !canBrowse()}
                        title={canBrowse() ? '用系统文件选择器选择 DSH 程序' : '只有思源桌面端能打开系统文件选择器'}
                        onClick={() => void choose()}>
                        {picking() ? '选择中…' : '选择程序…'}
                    </button>
                    <Show when={appPath().trim()}>
                        <button class="b3-button b3-button--text" style={CONTROL_STYLE}
                            disabled={running()}
                            onClick={useAutoDetect}>使用自动探测</button>
                    </Show>
                </div>
            </Form.Wrap>
        </>
    );
}
