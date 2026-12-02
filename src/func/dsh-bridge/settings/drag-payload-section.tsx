/**
 * 「拖拽载荷」设置行。
 *
 * 拖整块时插什么。默认只发一行 meta 引用：正文由 DSH 会话里的 `mcp__siyuan__*`
 * 工具自己取，比把整块 Markdown 塞进输入框更省 token，也不会把排版噪音带进对话。
 */
import { Show, createSignal, type JSX } from 'solid-js';

import Form from '@/libs/components/Form';
import { SelectInput } from '@/libs/components/Elements';
import { DEFAULT_BLOCK_REF_TEMPLATE } from '../block-payload';
import type { BlockDragPayload, DockConfig } from '../dock-controller';

export interface DragPayloadSectionProps {
    config: DockConfig;
    saveConfig: () => void | Promise<void>;
}

export function DragPayloadSection(props: DragPayloadSectionProps): JSX.Element {
    const [payload, setPayload] = createSignal<BlockDragPayload>(props.config.blockDragPayload);
    const [template, setTemplate] = createSignal(props.config.blockRefTemplate);

    // 配置对象的变更走 in-place 修改：它是 index.tsx 持有的同一份引用，
    // 面板不重新创建它，只把用户的选择写回去再触发持久化。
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
