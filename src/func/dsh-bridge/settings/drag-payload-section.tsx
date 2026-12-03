/**
 * 「拖拽载荷」设置行。
 *
 * 拖整块时插什么。默认只发一行 meta 引用：正文由 DSH 会话里的 `mcp__siyuan__*`
 * 工具自己取，比把整块 Markdown 塞进输入框更省 token，也不会把排版噪音带进对话。
 *
 * 拖选区默认再附一行带 `selection` 的块引用：只有裸文本时模型不知道这段字出自
 * 哪一块的第几个字符，要么反问、要么把整块读一遍。开关留给「只要文字」的场景。
 */
import { Show, createSignal, type JSX } from 'solid-js';

import Form from '@/libs/components/Form';
import { CheckboxInput, SelectInput } from '@/libs/components/Elements';
import { DEFAULT_BLOCK_REF_TEMPLATE } from '../block-payload';
import type { BlockDragPayload, DockConfig } from '../dock-controller';

export interface DragPayloadSectionProps {
    config: DockConfig;
    saveConfig: () => void | Promise<void>;
}

export function DragPayloadSection(props: DragPayloadSectionProps): JSX.Element {
    const [payload, setPayload] = createSignal<BlockDragPayload>(props.config.blockDragPayload);
    const [template, setTemplate] = createSignal(props.config.blockRefTemplate);
    const [selectionRef, setSelectionRef] = createSignal(props.config.selectionRef !== false);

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

    const changeSelectionRef = (value: boolean) => {
        setSelectionRef(value);
        props.config.selectionRef = value;
        void props.saveConfig();
    };

    return (
        <Form.Wrap
            title="拖拽载荷"
            description="拖整块进侧栏时插入什么。模板支持 <code>{id}</code> <code>{type}</code> <code>{doc}</code> <code>{anchor}</code> <code>{selection}</code>；缺 <code>doc</code>/<code>anchor</code>/<code>selection</code> 时整段属性会省略。"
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
            {/* 用 div 而不是 label 包住开关：label 会把点击转发给 input，
                在部分宿主里会和 input 自身的点击叠成「点一下翻两次」 */}
            <div style={{ display: 'flex', gap: '8px', 'align-items': 'center', 'flex-wrap': 'wrap',
                          'font-size': '12px', 'margin-top': '8px' }}>
                <CheckboxInput checked={selectionRef()} changed={changeSelectionRef} />
                <span>拖选区时附带块定位</span>
                <span style={{ opacity: '0.7' }}>
                    在选中文本后加一行引用（含 <code>selection="起-止"</code>），关掉则只发文字
                </span>
            </div>
        </Form.Wrap>
    );
}
