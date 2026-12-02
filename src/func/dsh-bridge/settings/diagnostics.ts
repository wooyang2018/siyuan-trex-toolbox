/**
 * 「复制诊断信息」的内容。
 *
 * 抽成纯函数是为了能单测：它原来内联在组件闭包里，一行都测不到，而它正好是
 * 用户报障时唯一能拿到的现场（状态、依赖、路径、探测结论、执行步骤）。
 *
 * 输出是给人看的纯文本，一行一个 `key: value`，方便贴进 issue。
 */
import type { DshEndpoint } from '../dsh-token';
import type { BundleDrift, DshLiveness, DshState, ExecutableProbe } from '../dsh-bootstrap';
import type { BlockedAction } from '../bootstrap-summary';

/**
 * 时间戳只在这里用。
 *
 * 不 import `./shared`：那个模块还带着 UI 样式常量，而本文件是纯文本拼装，
 * 应当能被单测直接加载（Node 的 type stripping 解析不了无扩展名的相对 import）。
 */
const formatStamp = (value: string): string => {
    if (!value) return '写入时间未知';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleTimeString('zh-CN', { hour12: false });
};

export interface DiagnosticsInput {
    summary: string;
    state: DshState;
    endpoint: DshEndpoint;
    alive: DshLiveness | null;
    drift: BundleDrift | null;
    exe: ExecutableProbe | null;
    appPath: string;
    blocked: BlockedAction | null;
    lastError: string;
    lastSteps: string[];
}

/** 拼出完整的诊断文本；调用方负责把它放进剪贴板 */
export function buildDiagnostics(input: DiagnosticsInput): string {
    const { summary, state, endpoint, alive, drift, exe, appPath, blocked, lastError, lastSteps } = input;
    const lines: string[] = [
        `summary: ${summary}`,
        `state: ${state.kind}${state.kind === 'unknown' ? ` (${state.reason})` : ''}`,
    ];

    if (state.kind !== 'unknown') {
        lines.push(
            `profile: ${state.target.profile} (${state.target.profileDir})`,
            `dependency: ${state.status.specifier ?? '(none)'}`,
            `resolved: ${state.status.resolvedDir ?? '(none)'}`,
            `staged: ${state.target.staged}`,
        );
    }

    lines.push(
        `endpoint: ${endpoint.kind === 'ready'
            ? `${endpoint.url} @ ${formatStamp(endpoint.writtenAt)}`
            : endpoint.reason}`,
        `liveness: ${alive
            ? `${alive.running ? 'running' : 'stopped'} · ${alive.reason}`
            : '(probing)'}`,
        drift
            ? `bundle: available=${drift.available} changed=${drift.changed}`
                + ` source=${drift.sourceVersion || '-'} installed=${drift.installedVersion || '-'}`
                + ` files=${drift.files}${drift.reason ? ` (${drift.reason})` : ''}`
            : 'bundle: (unavailable)',
        `executable: ${appPath.trim() ? `${appPath.trim()} (manual)` : exe?.path ?? '(not found)'}`
            + `${exe?.verified ? ' · verified' : ''}`,
        `candidates: ${(exe?.candidates ?? []).join(' | ') || '(none)'}`,
    );

    if (blocked) lines.push(`blocked: ${blocked.message}`);
    if (lastError) lines.push(`last error: ${lastError}`);
    if (lastSteps.length) lines.push(`steps: ${lastSteps.join(' → ')}`);
    return lines.join('\n');
}
