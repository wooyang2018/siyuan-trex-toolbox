/**
 * AI 侧边栏（DSH Bridge）的设置面板
 *
 * 从 `index.tsx` 拆出来，只通过 props 拿运行时依赖（配置对象、持久化函数、
 * DSH 接入所需的路径与探测），不反向 import 模块状态，避免循环依赖。
 *
 * 没有「地址列表」：侧栏只连 DSH，地址由 DSH 侧自动落盘。
 */
import { For, Show, createSignal, onMount, type JSX } from 'solid-js';
import { createStore } from 'solid-js/store';
import { showMessage } from 'siyuan';

import Form from '@/libs/components/Form';
import { SelectInput } from '@/libs/components/Elements';
import type { BlockDragPayload, DockConfig, PromptPreset } from './dock-controller';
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
    defaultPrompts: PromptPreset[];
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

interface ExecutableFieldProps {
    appPath: () => string;
    setAppPath: (value: string) => void;
    probe: () => ExecutableProbe | null;
    /** 值变了要重新探测（面板状态依赖可执行文件） */
    onChanged: () => void;
}

/**
 * DSH 程序路径：先把探测到的值摆出来，用户不用手填。
 *
 * 输入框只在「探测不到」或用户主动点「手动指定」时出现 —— 一个默认空的输入框
 * 会让人以为必须自己去安装目录里找 exe。
 */
function ExecutableField(props: ExecutableFieldProps): JSX.Element {
    const [editing, setEditing] = createSignal(false);
    const detected = () => props.probe()?.path ?? null;
    const effective = () => props.appPath().trim() || detected() || '';
    const verified = () => props.probe()?.verified ?? false;

    return (
        <div style={{ 'margin-top': '4px', 'font-size': '12px', 'line-height': '1.9' }}>
            <div style={{ display: 'flex', gap: '6px', 'align-items': 'baseline', 'flex-wrap': 'wrap' }}>
                <span style={{ opacity: '0.8' }}>DSH 程序：</span>
                <Show when={effective()}
                    fallback={<span style={{ color: 'var(--b3-theme-error)' }}>没有自动探测到</span>}>
                    <code style={{ 'word-break': 'break-all' }}>{effective()}</code>
                </Show>
                <Show when={effective() && !props.appPath().trim()}>
                    <span style={{ opacity: '0.6' }}>
                        {verified() ? '已确认是 DSH 安装' : '未确认是 DSH 安装'}
                    </span>
                </Show>
                <button class="b3-button b3-button--text"
                    style={{ padding: '0 4px', height: '20px', 'font-size': '12px', 'min-height': '0' }}
                    onClick={() => setEditing(!editing())}>{editing() ? '收起' : '手动指定'}</button>
            </div>
            <Show when={editing()}>
                <Form.Input type="textinput" key="dsh-app-path"
                    value={effective()} placeholder="自动探测失败时填 DSH 可执行文件"
                    style={{ width: '100%', 'margin-top': '4px' }} fn_size={false}
                    changed={(v) => { props.setAppPath(v); props.onChanged(); }} />
                <Show when={!detected() && (props.probe()?.candidates.length ?? 0) > 0}>
                    <div style={{ opacity: '0.55', 'word-break': 'break-all' }}>
                        探测过：{props.probe()!.candidates.join(' ｜ ')}
                    </div>
                </Show>
            </Show>
        </div>
    );
}

type PrimaryMode = 'install' | 'update' | 'uninstall' | 'retry' | 'none';

/**
 * 接入状态卡：一行徽标说结论，几行只读事实说依据，一个主按钮做当前该做的事。
 *
 * - 未接入 → 「接入 DSH」；已接入且有新内容 → 「更新 bundle」；一致 → 「已是最新」（不可点）。
 * - 「撤销接入」是危险动作，收进 ⋯ 里二次确认，不占主区域。
 * - 被「DSH 还在运行」拦下时不弹确认框：原地给一个「我已退出，继续」。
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
    const [menuOpen, setMenuOpen] = createSignal(false);
    const [confirmRemove, setConfirmRemove] = createSignal(false);

    const describeEndpoint = (): string => {
        const endpoint = props.endpoint();
        if (endpoint.kind === 'ready') {
            let host = endpoint.url;
            try { host = new URL(endpoint.url).host; } catch { /* 保底显示原串 */ }
            return `${host}（记录于 ${formatStamp(endpoint.writtenAt)}）`;
        }
        return endpoint.reason === 'bad-record' ? '记录文件格式不对' : '还没有拿到';
    };

    const profileName = (): string => {
        const current = state();
        return 'target' in current ? current.target.profile : '—';
    };

    const badge = (): { label: string; color: string } => {
        const current = state();
        if (current.kind === 'installed') {
            return drift()?.changed
                ? { label: '已接入 · 有更新', color: 'var(--b3-theme-warning, #d9a007)' }
                : { label: '已接入', color: 'var(--b3-theme-success, #3a9d5d)' };
        }
        if (current.kind === 'registered-only') return { label: '接入不完整', color: 'var(--b3-theme-warning, #d9a007)' };
        if (current.kind === 'not-installed') return { label: '未接入', color: 'var(--b3-theme-on-surface, #888)' };
        return { label: '无法检测', color: 'var(--b3-theme-error)' };
    };

    const detailLine = (): string => {
        const current = state();
        switch (current.kind) {
            case 'installed':
                return `依赖 ${current.status.specifier ?? current.status.resolvedDir}`;
            case 'registered-only':
                return `bundle 已注册，但 node_modules 里解析不到（${current.status.specifier ?? 'package.json 里没有这条依赖'}）`;
            case 'not-installed':
                return `目标 profile「${current.target.profile}」还没装`;
            default:
                return `无法检测：${current.reason}`;
        }
    };

    const livenessLine = (): string => {
        const current = alive();
        if (!current) return 'DSH：探测中…';
        return `DSH：${current.running ? '运行中' : '已退出'} · ${current.reason}`;
    };

    const driftLine = (): string => {
        const current = drift();
        if (!current) return 'bundle：比对不可用';
        if (!current.available) return `bundle：${current.reason ?? '无法比对'}`;
        if (!current.changed) {
            return `bundle ${current.sourceVersion || '—'} · 与插件内置一致（${current.files} 个文件）`;
        }
        const from = current.installedVersion ? `profile ${current.installedVersion}` : 'profile 里是旧内容';
        const to = current.sourceVersion ? `内置 ${current.sourceVersion}` : '插件里有新内容';
        return `bundle 需要更新：${from} → ${to}`;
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
            `detail: ${detailLine()}`,
            `liveness: ${livenessLine()}`,
            `bundle: ${driftLine()}`,
            `endpoint: ${describeEndpoint()}`,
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

    const smallButton = {
        padding: '0 6px', height: '22px', 'font-size': '12px', 'min-height': '0',
    } as const;

    return (
        <Form.Wrap
            title="接入 DeepSeek Harness"
            description={`把插件自带的 <code>${BUNDLE_PACKAGE}</code> 装进本机的 DSH profile。写入 profile 需要 DSH 已退出；bundle 内容有更新时主按钮会变成「更新 bundle」，刷新暂存副本即可，不用重跑安装。`}
            direction="row"
        >
            <div style={{
                border: '1px solid var(--b3-border-color)', 'border-radius': '6px',
                padding: '10px 12px', 'font-size': '12px', 'line-height': '1.9',
            }}>
                {/* 第一行：状态徽标 + 主操作 */}
                <div style={{ display: 'flex', gap: '8px', 'align-items': 'center', 'flex-wrap': 'wrap' }}>
                    <span style={{ display: 'inline-flex', 'align-items': 'center', gap: '5px', 'font-weight': '600' }}>
                        <span style={{
                            width: '7px', height: '7px', 'border-radius': '50%',
                            background: badge().color, display: 'inline-block',
                        }} />
                        {badge().label}
                    </span>
                    <span style={{ opacity: '0.7' }}>profile「{profileName()}」</span>
                    <span style={{ flex: '1' }} />
                    <button class="b3-button"
                        style={{ ...smallButton, 'min-width': '92px' }}
                        disabled={running() || primary().mode === 'none'}
                        onClick={() => void start(primary().mode)}>
                        {running() ? '执行中…' : primary().label}
                    </button>
                    <button class="b3-button b3-button--text" title="更多操作"
                        style={{ ...smallButton, padding: '0 4px' }}
                        disabled={running()}
                        onClick={() => setMenuOpen(!menuOpen())}>⋯</button>
                </div>

                {/* 只读事实 */}
                <div style={{ opacity: '0.8' }}>{detailLine()}</div>
                <div style={{ opacity: '0.8' }}>{livenessLine()}</div>
                <div style={{ opacity: '0.8' }}>{driftLine()}</div>
                <div style={{ opacity: '0.55' }}>当前地址：{describeEndpoint()}</div>

                <Show when={menuOpen()}>
                    <div style={{
                        'margin-top': '6px', 'padding-top': '6px', display: 'flex', gap: '10px', 'flex-wrap': 'wrap',
                        'border-top': '1px dashed var(--b3-border-color)',
                    }}>
                        <button class="b3-button b3-button--text" style={smallButton}
                            onClick={() => { setMenuOpen(false); refresh(); }}>重新检测</button>
                        <button class="b3-button b3-button--text" style={smallButton}
                            onClick={copyDiagnostics}>复制诊断信息</button>
                        <Show when={state().kind !== 'not-installed'}>
                            <button class="b3-button b3-button--text"
                                style={{ ...smallButton, color: 'var(--b3-theme-error)' }}
                                onClick={() => { setMenuOpen(false); setConfirmRemove(true); }}>撤销接入…</button>
                        </Show>
                    </div>
                </Show>

                <Show when={confirmRemove()}>
                    <div style={{
                        'margin-top': '6px', padding: '8px 10px', 'border-radius': '4px',
                        border: '1px solid var(--b3-theme-error)',
                    }}>
                        撤销会从 profile 移除依赖与 bundle 注册，并删除暂存副本。
                        <div style={{ display: 'flex', gap: '8px', 'margin-top': '6px' }}>
                            <button class="b3-button b3-button--outline" style={smallButton}
                                onClick={() => { setConfirmRemove(false); void start('uninstall'); }}>确认撤销</button>
                            <button class="b3-button b3-button--text" style={smallButton}
                                onClick={() => setConfirmRemove(false)}>取消</button>
                        </div>
                    </div>
                </Show>

                <Show when={blocked()}>
                    <div style={{
                        'margin-top': '6px', padding: '8px 10px', 'border-radius': '4px',
                        border: '1px solid var(--b3-theme-warning, #d9a007)',
                    }}>
                        <div>{blocked()!.message}</div>
                        <div style={{ display: 'flex', gap: '8px', 'margin-top': '6px' }}>
                            <button class="b3-button b3-button--outline" style={smallButton}
                                onClick={() => {
                                    const mode = blocked()!.mode;
                                    setBlocked(null);
                                    void start(mode, true);
                                }}>我已退出，继续</button>
                            <button class="b3-button b3-button--text" style={smallButton}
                                onClick={() => setBlocked(null)}>知道了</button>
                        </div>
                    </div>
                </Show>

                <Show when={message()}>
                    <div style={{
                        'margin-top': '6px', padding: '8px 10px', 'border-radius': '4px',
                        'background-color': 'var(--b3-theme-surface)',
                    }}>
                        <div>{message()}</div>
                        <Show when={steps().length}>
                            <div style={{ 'margin-top': '4px', opacity: '0.65', 'font-family': 'monospace', 'font-size': '11px' }}>
                                <For each={steps()}>{(step) => <div>· {step}</div>}</For>
                            </div>
                        </Show>
                    </div>
                </Show>

                <ExecutableField
                    appPath={appPath}
                    setAppPath={(value) => { setAppPath(value); props.setAppPath(value); }}
                    probe={exe}
                    onChanged={refresh} />
            </div>
        </Form.Wrap>
    );
}

// =====================================================================
// 主面板
// =====================================================================

export function DshBridgeSettingPanel(props: SettingsPanelProps): JSX.Element {
    const config = props.config;

    // ── 提示词设置 ──
    const [prompts, setPrompts] = createStore<PromptPreset[]>([...config.prompts]);

    const syncPromptsAndSave = () => { config.prompts = [...prompts]; props.saveConfig(); };

    const handlePromptChange = (i: number, field: keyof PromptPreset, v: string) => {
        setPrompts(i, field, v); syncPromptsAndSave();
    };
    const handlePromptAdd = () => {
        setPrompts(prompts.length, {
            id: Date.now().toString(),
            icon: '💬', name: '', template: ''
        });
        syncPromptsAndSave();
    };
    const handlePromptDelete = (i: number) => {
        setPrompts(prev => prev.filter((_, idx) => idx !== i));
        syncPromptsAndSave();
    };
    const handleResetPrompts = () => {
        const defaults = props.defaultPrompts.map(p => ({ ...p }));
        setPrompts(defaults);
        config.prompts = [...defaults];
        props.saveConfig();
    };

    return (
        <div class="config__tab-container">
            {/* ── 提示词预设 ── */}
            <Form.Wrap
                title="提示词预设"
                description="点击侧边栏中的提示词芯片，模板内容会被解析后发送到 AI。支持变量：{{selection}} 当前选中文本、{{docTitle}} 文档标题、{{docId}} 文档 ID"
                direction="row"
            >
                <For each={prompts}>
                    {(entry, i) => (
                        <div style={{
                            display: 'flex', gap: '6px', 'align-items': 'flex-start',
                            'margin-bottom': '8px', 'padding-bottom': '8px',
                            'border-bottom': '1px dashed var(--b3-border-color)'
                        }}>
                            {/* 图标 */}
                            <Form.Input type="textinput" key={`picon-${i()}`}
                                value={entry.icon} placeholder="🔬"
                                style={{ width: '48px', 'text-align': 'center' }} fn_size={false}
                                changed={(v) => handlePromptChange(i(), 'icon', v)} />
                            {/* 名称 */}
                            <Form.Input type="textinput" key={`pname-${i()}`}
                                value={entry.name} placeholder="提示词名称"
                                style={{ width: '120px' }} fn_size={false}
                                changed={(v) => handlePromptChange(i(), 'name', v)} />
                            {/* 模板 */}
                            <Form.Input type="textarea" key={`ptemplate-${i()}`}
                                value={entry.template}
                                placeholder="模板内容，支持 {{selection}} {{docTitle}} {{docId}}"
                                style={{ flex: '1', 'min-height': '60px', 'font-size': '12px' }}
                                changed={(v) => handlePromptChange(i(), 'template', v)} />
                            {/* 删除 */}
                            <button class="b3-button b3-button--outline"
                                style={{ padding: '2px 8px', height: '26px', 'flex-shrink': '0' }}
                                onClick={() => handlePromptDelete(i())}>删除</button>
                        </div>
                    )}
                </For>
                <div style={{ display: 'flex', gap: '8px', 'margin-top': '4px' }}>
                    <button class="b3-button b3-button--outline"
                        style={{ width: 'fit-content' }}
                        onClick={handlePromptAdd}>+ 添加提示词</button>
                    <button class="b3-button b3-button--outline"
                        style={{ width: 'fit-content', opacity: '0.7' }}
                        onClick={handleResetPrompts}>↺ 恢复默认</button>
                </div>
            </Form.Wrap>

            {/* ── 拖拽载荷 ── */}
            <DragPayloadSection config={config} saveConfig={props.saveConfig} />

            {/* ── DSH 接入 ── */}
            <DshBootstrapSection
                getAppPath={props.getAppPath}
                setAppPath={props.setAppPath}
                options={props.bootstrapOptions}
                endpoint={props.endpoint} />
        </div>
    );
}
