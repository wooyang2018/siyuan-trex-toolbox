/**
 * DeepSeek Harness 侧边栏的设置面板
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
import type { DockConfig, PromptPreset } from './dock-controller';
import type { DshEndpoint } from './dsh-token';
import {
    BUNDLE_PACKAGE,
    detectState,
    installToDsh,
    uninstallFromDsh,
    type BootstrapOptions,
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
// DSH 接入
// =====================================================================

interface BootstrapSectionProps {
    getAppPath: () => string;
    setAppPath: (value: string) => void;
    options: () => BootstrapOptions | null;
    endpoint: () => DshEndpoint;
}

/**
 * 让全新 DSH profile 一次接上：复制包 → 调 DSH 自己的安装流程 → 注册 bundle。
 *
 * 三步都要求 DSH 已退出，所以先给确认态，把要做的事列清楚再执行。
 * 地址由 DSH 侧自动落盘，这里只做只读展示。
 */
function DshBootstrapSection(props: BootstrapSectionProps): JSX.Element {
    const [status, setStatus] = createSignal('检测中…');
    const [confirming, setConfirming] = createSignal<null | 'install' | 'uninstall'>(null);
    const [appPath, setAppPath] = createSignal(props.getAppPath());

    const describeEndpoint = (): string => {
        const endpoint = props.endpoint();
        if (endpoint.kind === 'ready') {
            let host = endpoint.url;
            try { host = new URL(endpoint.url).host; } catch { /* 保底显示原串 */ }
            return `当前地址：${host}（${endpoint.writtenAt || '写入时间未知'}）`;
        }
        return endpoint.reason === 'bad-record'
            ? '当前地址：记录文件格式不对'
            : '当前地址：还没有拿到';
    };

    const refresh = () => {
        const options = props.options();
        if (!options) {
            setStatus('无法定位插件目录（非桌面端或缺少 Node 能力）');
            return;
        }
        try {
            const state = detectState(options);
            if (state.kind === 'installed') {
                setStatus(`已接入 profile「${state.target.profile}」`);
            } else if (state.kind === 'not-installed') {
                setStatus(`未接入（目标 profile「${state.target.profile}」）`);
            } else {
                setStatus(`未知：${state.reason}`);
            }
        } catch (error) {
            setStatus(`检测失败：${String(error)}`);
        }
    };

    onMount(refresh);

    const run = (mode: 'install' | 'uninstall') => {
        const options = props.options();
        if (!options) {
            showMessage('无法定位插件目录，请在桌面端使用', 3000, 'error');
            return;
        }
        setConfirming(null);
        showMessage(mode === 'install' ? '正在接入 DSH，请稍候…' : '正在撤销接入，请稍候…', 4000, 'info');
        // spawnSync 会阻塞渲染进程，先让提示画出来再执行
        setTimeout(() => {
            const result = mode === 'install' ? installToDsh(options) : uninstallFromDsh(options);
            console.info('[DSH bootstrap]', mode, result.steps);
            showMessage(result.message, result.ok ? 5000 : 7000, result.ok ? 'info' : 'error');
            refresh();
        }, 60);
    };

    return (
        <Form.Wrap
            title="接入 DeepSeek Harness"
            description={`把插件自带的 ${BUNDLE_PACKAGE} 装进本机的 DSH profile。需要先退出 DeepSeek Harness。`}
            direction="row"
        >
            <div style={{ display: 'flex', gap: '8px', 'align-items': 'center', 'flex-wrap': 'wrap' }}>
                <span style={{ 'font-size': '12px', opacity: '0.8' }}>{status()} · {describeEndpoint()}</span>
                <button class="b3-button b3-button--outline"
                    style={{ width: 'fit-content', padding: '2px 10px', height: '26px' }}
                    onClick={() => setConfirming('install')}>接入 DSH</button>
                <button class="b3-button b3-button--outline"
                    style={{ width: 'fit-content', padding: '2px 10px', height: '26px', opacity: '0.75' }}
                    onClick={() => setConfirming('uninstall')}>撤销接入</button>
                <button class="b3-button b3-button--outline"
                    style={{ width: 'fit-content', padding: '2px 10px', height: '26px', opacity: '0.6' }}
                    onClick={refresh}>重新检测</button>
            </div>

            <Show when={confirming()}>
                <div style={{
                    'margin-top': '8px', padding: '8px 10px', 'font-size': '12px', 'line-height': '1.8',
                    border: '1px solid var(--b3-border-color)', 'border-radius': '4px',
                }}>
                    <Show when={confirming() === 'install'}
                        fallback={<div>将撤销接入：从 profile 移除依赖、取消 bundle 注册、删除暂存副本。</div>}>
                        <div>
                            将要执行：<br />
                            ① 把 <code>dsh-bundle</code> 复制到 <code>~/.dsh/local-bundles/{BUNDLE_PACKAGE}</code><br />
                            ② 用 DSH 自己的安装流程写入目标 profile<br />
                            ③ 把 <code>{BUNDLE_PACKAGE}</code> 注册进 <code>dsh.profile.bundles</code>
                        </div>
                    </Show>
                    <div style={{ 'margin-top': '6px', color: 'var(--b3-theme-error)' }}>
                        请确认 DeepSeek Harness 已完全退出，否则会因文件占用失败。
                    </div>
                    <div style={{ display: 'flex', gap: '8px', 'margin-top': '8px' }}>
                        <button class="b3-button b3-button--outline"
                            style={{ padding: '2px 12px', height: '26px' }}
                            onClick={() => run(confirming()!)}>确认执行</button>
                        <button class="b3-button b3-button--outline"
                            style={{ padding: '2px 12px', height: '26px', opacity: '0.7' }}
                            onClick={() => setConfirming(null)}>取消</button>
                    </div>
                </div>
            </Show>

            <Form.Input type="textinput" key="dsh-app-path"
                value={appPath()} placeholder="DSH 可执行文件（自动探测失败时填）"
                style={{ width: '100%', 'margin-top': '8px' }} fn_size={false}
                changed={(v) => { setAppPath(v); props.setAppPath(v); refresh(); }} />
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

            {/* ── DSH 接入 ── */}
            <DshBootstrapSection
                getAppPath={props.getAppPath}
                setAppPath={props.setAppPath}
                options={props.bootstrapOptions}
                endpoint={props.endpoint} />
        </div>
    );
}
