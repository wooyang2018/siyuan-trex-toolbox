/**
 * 把「DSH 接入」的一堆探测结果压成一行：状态点 + 一句话 + 主按钮。
 *
 * 纯函数，不碰 IO，面板与单测共用。设计约束：
 * - 一句话最多三段（用 ` · ` 连接），只写和当前状态相关的事实；
 * - 失败 / 被拦才有 alert，成功只靠 toast，不留常驻行；
 * - 路径、依赖串、文件数这类细节不进摘要，统一走「复制诊断信息」。
 */
import type { BundleDrift, DshLiveness, DshState, ExecutableProbe } from './dsh-bootstrap';

export type PrimaryMode = 'install' | 'update' | 'uninstall' | 'retry' | 'none';
export type BadgeTone = 'ok' | 'warn' | 'muted' | 'error';

export interface BlockedAction {
    message: string;
    /** 被拦下的是哪个动作：用户点「我已退出，继续」时要原样重跑它 */
    mode: 'install' | 'update' | 'uninstall';
}

export interface SummaryInput {
    state: DshState;
    alive: DshLiveness | null;
    drift: BundleDrift | null;
    exe: ExecutableProbe | null;
    /** 用户手动填写的程序路径（空 = 未填） */
    appPath: string;
    running: boolean;
    blocked: BlockedAction | null;
    /** 最近一次失败的完整信息；成功时为空 */
    lastError: string;
}

export interface BootstrapSummary {
    badge: { label: string; tone: BadgeTone };
    summary: string;
    primary: { label: string; mode: PrimaryMode; assumeClosed: boolean };
    alert: string | null;
    /** 没有可用的 DSH 程序（自动探测和用户选择都没有结果），摘要里点明这一点 */
    missingExecutable: boolean;
}

export const SUMMARY_SEPARATOR = ' · ';
const MAX_ALERT_CHARS = 80;

const join = (parts: Array<string | null | undefined | false>): string =>
    parts.filter((part): part is string => Boolean(part)).slice(0, 3).join(SUMMARY_SEPARATOR);

/** 从 `host:port` 风格的 reason 里取地址；取不到就返回 null */
const hostOf = (reason: string): string | null => {
    const match = /(?:https?:\/\/)?(\d{1,3}(?:\.\d{1,3}){3}:\d+|localhost:\d+)/.exec(reason);
    return match ? match[1] : null;
};

/**
 * 长错误只留第一句 + 退出码：完整 stderr/日志路径放进诊断信息。
 * 「第一句」以中文冒号、换行或句号为界。
 */
export function shortenError(message: string): string {
    const text = (message ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    const exit = /退出码\s*(-?\d+|未知)/.exec(text);
    let head = text.split(/[：:\n。]/)[0].trim() || text;
    if (exit && !head.includes('退出码')) head = `${head}（退出码 ${exit[1]}）`;
    return head.length > MAX_ALERT_CHARS ? `${head.slice(0, MAX_ALERT_CHARS - 1)}…` : head;
}

const hasExecutable = (input: SummaryInput): boolean =>
    Boolean(input.appPath.trim() || input.exe?.path);

const runningText = (alive: DshLiveness | null): string | null => {
    if (!alive) return null;
    return alive.running ? 'DSH 运行中' : 'DSH 未运行';
};

/**
 * 写 profile 之前的「要不要先退出」提示。
 *
 * 只有确认在跑时才说「先退出」；确认没跑就明确说「可以直接接入」；
 * 探测结果没出来就什么都不说 —— 不猜。
 */
const beforeWriteText = (alive: DshLiveness | null): string | null => {
    if (!alive) return null;
    return alive.running ? '需先退出 DSH 才能写入' : 'DSH 未运行，可以直接写入';
};

export function summarizeBootstrap(input: SummaryInput): BootstrapSummary {
    const { state, alive, drift, running, blocked, lastError } = input;
    const missingExecutable = !hasExecutable(input);
    const missingExe = missingExecutable ? '未找到 DSH 程序' : null;

    let badge: BootstrapSummary['badge'];
    let summary: string;
    let primary: BootstrapSummary['primary'];

    switch (state.kind) {
        case 'installed': {
            const profile = `已接入 profile「${state.target.profile}」`;
            if (!drift || !drift.available) {
                badge = { label: '已接入', tone: 'ok' };
                summary = join([profile, 'bundle 无法比对', missingExe ?? runningText(alive)]);
                primary = { label: '重新检测', mode: 'retry', assumeClosed: false };
            } else if (drift.changed) {
                const from = drift.installedVersion || '旧版';
                const to = drift.sourceVersion || '新版';
                badge = { label: '有更新', tone: 'warn' };
                // DSH 在跑就必须先说清楚：更新会被拦，不然用户点下去才被告知「请先退出」
                summary = join([`bundle 有更新（profile ${from} → 内置 ${to}）`, missingExe ?? runningText(alive)]);
                primary = { label: '更新 bundle', mode: 'update', assumeClosed: false };
            } else {
                badge = { label: '已接入', tone: 'ok' };
                summary = join([profile, `bundle ${drift.sourceVersion || '—'}`, missingExe ?? runningText(alive)]);
                primary = { label: '已是最新', mode: 'none', assumeClosed: false };
            }
            break;
        }
        case 'registered-only':
            badge = { label: '接入不完整', tone: 'warn' };
            // 修复和安装一样要写 profile，DSH 在跑就会被拦；
            // 摘要必须先说清这点，否则用户点下去才被告知
            summary = join(['profile 里有登记但找不到包', missingExe ?? beforeWriteText(alive)]);
            primary = { label: '修复接入', mode: 'install', assumeClosed: false };
            break;
        case 'not-installed':
            badge = { label: '未接入', tone: 'muted' };
            summary = join([`profile「${state.target.profile}」尚未接入`, missingExe ?? beforeWriteText(alive)]);
            primary = { label: '接入 DSH', mode: 'install', assumeClosed: false };
            break;
        default:
            badge = { label: '无法检测', tone: 'error' };
            summary = `无法检测：${state.reason}`;
            primary = { label: '重新检测', mode: 'retry', assumeClosed: false };
    }

    let alert: string | null = null;
    if (blocked) {
        const host = hostOf(blocked.message) ?? hostOf(alive?.reason ?? '');
        alert = `DSH 正在运行${host ? `（${host}）` : ''}，请先退出再继续`;
        primary = { label: '我已退出，继续', mode: blocked.mode, assumeClosed: true };
    } else if (lastError) {
        alert = shortenError(lastError);
    }

    if (running) primary = { ...primary, label: '执行中…' };

    return { badge, summary, primary, alert, missingExecutable };
}
