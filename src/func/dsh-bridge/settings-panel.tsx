/**
 * AI 侧边栏（DSH Bridge）的设置面板
 *
 * 从 `index.tsx` 拆出来，只通过 props 拿运行时依赖（配置对象、持久化函数、
 * DSH 接入所需的路径与探测），不反向 import 模块状态，避免循环依赖。
 *
 * 排版跟随「番茄钟 / WebSocket」两页：一行一个事实或一项配置（左侧标签 + 灰色
 * 说明，右侧一个控件），不自绘带边框的卡片，也不做折叠。没有「地址列表」：
 * 侧栏只连 DSH，地址由 DSH 侧自动落盘。
 */
import { Show, createSignal, onMount, type JSX } from 'solid-js';
import { showMessage } from 'siyuan';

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

/** 说明文字走 innerHTML，路径/依赖这类用户可见值要先转义 */
const escapeHtml = (value: string): string =>
    (value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

type PrimaryMode = 'install' | 'update' | 'uninstall' | 'retry' | 'none';

/**
 * 接入区：一行一个事实，右侧只放该行自己的控件。
 *
 * - 状态行：结论 + 状态点 + 主按钮（接入 / 修复接入 / 更新 bundle / 已是最新）。
 * - profile / 进程 / bundle / 程序：只读事实，各自配一个动作（重新检测 / 复制诊断 /
 *   手动指定）。
 * - 错误与被拦不弹窗：出现时就地多一行提示 + 一个「我已退出，继续」。
 * - 撤销是危险动作，单独一行并二次确认。
 */
function DshBootstrapSection(props: BootstrapSectionProps): JSX.Element {
    const [state, setState] = createSignal<DshState>({ kind: 'unknown', reason: '检测中…' });
    const [alive, setAlive] = createSignal<DshLiveness | null>(null);
    const [exe, setExe] = createSignal<ExecutableProbe | null>(null);
    const [drift, setDrift] = createSignal<BundleDrift | null>(null);
    const [running, setRunning] = createSignal(false);
    const [blocked, setBlocked] = createSignal<{ message: string; mode: 'install' | 'uninstall' } | null>(null);
    const [message, setMessage] = createSignal('');
    const [steps, setSteps] = createSignal<string[]>([]);
    const [appPath, setAppPath] = createSignal(props.getAppPath());
    const [editingPath, setEditingPath] = createSignal(false);
    const [confirmRemove, setConfirmRemove] = createSignal(false);

    const endpoint = () => props.endpoint();

    const describeEndpoint = (): string => {
        const current = endpoint();
        if (current.kind === 'ready') {
            let host = current.url;
            try { host = new URL(current.url).host; } catch { /* 保底显示原串 */ }
            return `${host}（记录于 ${formatStamp(current.writtenAt)}）`;
        }
        return current.reason === 'bad-record' ? '记录文件格式不对' : '还没有拿到地址';
    };

    const profileName = (): string => {
        const current = state();
        return 'target' in current ? current.target.profile : '—';
    };

    const badge = (): { label: string; color: string } => {
        const current = state();
        if (current.kind === 'installed') {
            return drift()?.changed
                ? { label: '有更新', color: 'var(--b3-theme-warning, #d9a007)' }
                : { label: '已接入', color: 'var(--b3-theme-success, #3a9d5d)' };
        }
        if (current.kind === 'registered-only') return { label: '接入不完整', color: 'var(--b3-theme-warning, #d9a007)' };
        if (current.kind === 'not-installed') return { label: '未接入', color: 'var(--b3-theme-on-surface, #888)' };
        return { label: '无法检测', color: 'var(--b3-theme-error)' };
    };

    /** 状态行的说明：一句话结论 */
    const statusText = (): string => {
        const current = state();
        switch (current.kind) {
            case 'installed':
                return drift()?.changed
                    ? 'bundle 已装好，但插件里有新内容，可以一键更新'
                    : '已接入，与插件内置的 bundle 一致';
            case 'registered-only':
                return 'profile 里登记过了，但 node_modules 解析不到这个包';
            case 'not-installed':
                return `目标 profile「${current.target.profile}」还没装`;
            default:
                return `无法检测：${current.reason}`;
        }
    };

    /** profile 行的说明 */
    const profileText = (): string => {
        const current = state();
        if (current.kind === 'unknown') return '—';
        const target = `profile「${current.target.profile}」`;
        return current.status.specifier
            ? `${target} · 依赖 <code>${escapeHtml(current.status.specifier)}</code>`
            : `${target} · 没有依赖记录`;
    };

    /** 进程行的说明 */
    const livenessText = (): string => {
        const current = alive();
        if (!current) return `探测中…（${describeEndpoint()}）`;
        return `${current.running ? '运行中' : '已退出'} · ${current.reason}`;
    };

    /** bundle 行的说明 */
    const bundleText = (): string => {
        const current = drift();
        if (!current) return '比对不可用';
        if (!current.available) return current.reason ?? '无法比对';
        if (!current.changed) {
            return `${current.sourceVersion || '—'} · 与插件内置一致（${current.files} 个文件）`;
        }
        const from = current.installedVersion ? `profile ${current.installedVersion}` : 'profile 里是旧内容';
        const to = current.sourceVersion ? `内置 ${current.sourceVersion}` : '插件里有新内容';
        return `${from} → ${to}`;
    };

    /** 程序行的说明 */
    const programText = (): string => {
        const detected = exe()?.path ?? null;
        const manual = appPath().trim();
        const effective = manual || detected || '';
        if (!effective) return '没有自动探测到，可手动指定';
        if (manual) return `<code>${escapeHtml(effective)}</code>（手动指定）`;
        return `<code>${escapeHtml(effective)}</code> · ${exe()?.verified ? '已确认是 DSH 安装' : '未确认是 DSH 安装'}`;
    };

    const candidatesText = (): string => {
        const candidates = exe()?.candidates ?? [];
        return candidates.length
            ? `探测过：${candidates.map((item) => escapeHtml(item)).join(' ｜ ')}`
            : '自动探测没有找到候选路径';
    };

    const primary = (): { label: string; mode: PrimaryMode } => {
        const current = state();
        if (current.kind === 'unknown') return { label: '重新检测', mode: 'retry' };
        if (current.kind === 'not-installed') return { label: '接入 DSH', mode: 'install' };
        if (current.kind === 'registered-only') return { label: '修复接入', mode: 'install' };
        const currentDrift = drift();
        // 比对不了就不能说「已是最新」，否则等于把「没检查」说成「检查过」
        if (!currentDrift || !currentDrift.available) return { label: '重新检测', mode: 'retry' };
        if (currentDrift.changed) return { label: '更新 bundle', mode: 'update' };
        return { label: '已是最新', mode: 'none' };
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
        setMessage('');
        setSteps([]);
        setRunning(true);
        // spawnSync 会阻塞渲染进程：先让「执行中」这一帧画出来
        await new Promise((resolve) => setTimeout(resolve, 60));

        const merged: BootstrapOptions = {
            ...options,
            assumeClosed,
            onStep: (step) => setSteps((prev) => [...prev, step]),
        };

        try {
            const result = await (
                mode === 'update'
                    ? updateInstalledBundle(merged)
                    : mode === 'install' ? installToDsh(merged) : uninstallFromDsh(merged)
            );
            setMessage(result.message);
            if (!result.ok && /请先退出/.test(result.message)) {
                setBlocked({ message: result.message, mode: mode === 'install' ? 'install' : 'uninstall' });
            }
            showMessage(result.message, result.ok ? 5000 : 8000, result.ok ? 'info' : 'error');
        } catch (error) {
            setMessage(`执行失败：${String(error)}`);
            showMessage(`执行失败：${String(error)}`, 8000, 'error');
        } finally {
            setRunning(false);
            refresh();
        }
    };

    const copyDiagnostics = () => {
        const lines = [
            `profile: ${profileName()}`,
            `state: ${state().kind}`,
            `detail: ${statusText()}`,
            `dependency: ${profileText()}`,
            `liveness: ${livenessText()}`,
            `bundle: ${bundleText()}`,
            `executable: ${exe()?.path ?? '(未探测到)'}`,
            ...steps(),
        ];
        const text = lines.join('\n');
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

    return (
        <>
            <Form.Wrap title="接入状态" description={statusText()}>
                <div style={{ display: 'flex', gap: '8px', 'align-items': 'center', 'justify-content': 'flex-end' }}>
                    <span style={{ color: badge().color, 'white-space': 'nowrap', 'font-size': '12px' }}>
                        ● {badge().label}
                    </span>
                    <button class="b3-button" style={CONTROL_STYLE}
                        disabled={running() || primary().mode === 'none'}
                        onClick={() => void start(primary().mode)}>
                        {running() ? '执行中…' : primary().label}
                    </button>
                </div>
            </Form.Wrap>

            <Form.Wrap title="profile" description={profileText()}>
                <button class="b3-button b3-button--outline" style={CONTROL_STYLE}
                    disabled={running()}
                    onClick={refresh}>重新检测</button>
            </Form.Wrap>

            <Form.Wrap title="DSH 进程" description={livenessText()}>
                <button class="b3-button b3-button--outline" style={CONTROL_STYLE}
                    disabled={running()}
                    onClick={copyDiagnostics}>复制诊断信息</button>
            </Form.Wrap>

            <Form.Wrap title="bundle" description={bundleText()} />

            <Form.Wrap title="DSH 程序" description={programText()}>
                <button class="b3-button b3-button--outline" style={CONTROL_STYLE}
                    disabled={running()}
                    onClick={() => setEditingPath(!editingPath())}>{editingPath() ? '收起' : '手动指定'}</button>
            </Form.Wrap>

            <Show when={editingPath()}>
                <Form.Wrap title="手动指定路径" description={candidatesText()}>
                    <Form.Input type="textinput" key="dsh-app-path"
                        value={appPath() || exe()?.path || ''}
                        placeholder="例如 D:\deepseek-harness\DeepSeek Harness.exe"
                        style={{ width: '280px' }} fn_size={false}
                        changed={(value) => {
                            setAppPath(value);
                            props.setAppPath(value);
                            refresh();
                        }} />
                </Form.Wrap>
            </Show>

            <Show when={blocked()}>
                <Form.Wrap title="需要确认" description={blocked()!.message}>
                    <div style={{ display: 'flex', gap: '8px' }}>
                        <button class="b3-button b3-button--outline" style={CONTROL_STYLE}
                            onClick={() => {
                                const mode = blocked()!.mode;
                                setBlocked(null);
                                void start(mode, true);
                            }}>我已退出，继续</button>
                        <button class="b3-button b3-button--text" style={CONTROL_STYLE}
                            onClick={() => setBlocked(null)}>知道了</button>
                    </div>
                </Form.Wrap>
            </Show>

            <Show when={message()}>
                <Form.Wrap title="最近一次操作" description={message()} direction="row">
                    <Show when={steps().length}>
                        <div style={{ 'font-family': 'monospace', 'font-size': '11px', opacity: '0.7', 'line-height': '1.7' }}>
                            {steps().join(' → ')}
                        </div>
                    </Show>
                </Form.Wrap>
            </Show>

            <Form.Wrap title="撤销接入" description={`从 profile 移除 ${BUNDLE_PACKAGE} 的依赖与注册；不会动你自己的 checkout`}>
                <Show when={!confirmRemove()}
                    fallback={
                        <div style={{ display: 'flex', gap: '8px' }}>
                            <button class="b3-button b3-button--outline" style={CONTROL_STYLE}
                                disabled={running()}
                                onClick={() => { setConfirmRemove(false); void start('uninstall'); }}>确认撤销</button>
                            <button class="b3-button b3-button--text" style={CONTROL_STYLE}
                                onClick={() => setConfirmRemove(false)}>取消</button>
                        </div>
                    }>
                    <button class="b3-button b3-button--outline"
                        style={{ ...CONTROL_STYLE, color: 'var(--b3-theme-error)' }}
                        disabled={running() || !isInstalled()}
                        onClick={() => setConfirmRemove(true)}>撤销接入…</button>
                </Show>
            </Form.Wrap>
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
