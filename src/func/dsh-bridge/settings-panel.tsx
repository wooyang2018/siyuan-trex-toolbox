/**
 * AI 侧边栏（DSH Bridge）的设置面板。
 *
 * 只负责组合：真正的实现在 `./settings/` 下按职责拆开 ——
 *   - `drag-payload-section.tsx`  拖拽载荷
 *   - `bootstrap-section.tsx`     接入区（状态行 + 常驻的程序行 + ⋯ 菜单）
 *   - `diagnostics.ts`            「复制诊断信息」的文本（纯函数，可单测）
 *   - `shared.ts`                 样式常量与转义
 *
 * 只通过 props 拿运行时依赖（配置对象、持久化函数、探测入口），不反向 import
 * 模块状态，避免与 `index.tsx` 形成循环依赖。
 */
import type { JSX } from 'solid-js';

import type { DockConfig } from './dock-controller';
import type { DshEndpoint } from './dsh-token';
import type { BootstrapOptions } from './dsh-bootstrap';
import { DragPayloadSection } from './settings/drag-payload-section';
import { DshBootstrapSection } from './settings/bootstrap-section';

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
