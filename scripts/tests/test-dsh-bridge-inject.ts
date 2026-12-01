/**
 * dsh-bridge 输入框注入的验收测试
 *
 * 跑的是 src/func/dsh-bridge/inject-text.ts 里那份真实实现（生产路径通过
 * `.toString()` 把它序列化进 webview），只是把宿主换成 scripts/tests/fake-dom.ts。
 *
 * 覆盖的风险点：
 *   1. Lexical 这类富文本编辑器接管 paste —— 必须走 paste，且只插一次
 *   2. 编辑器不接管 paste 时要退到 execCommand
 *   3. textarea 必须走原型 setter（React 受控组件否则丢值）
 *   4. 拖拽落点命中的是编辑器子节点时，要归一到 contenteditable 根
 *   5. 没有可编辑目标时必须返回 false，让上层降级到剪贴板
 *   6. 已有内容时要追加，不能替换
 */

import { installDom, check, assert, summary } from './fake-dom.ts';
import { injectTextScript } from '../../src/func/dsh-bridge/inject-text.ts';

const TEXT = '被注入的内容';

function label(t: string) {
    console.log(`\n\x1b[1m▸ ${t}\x1b[0m`);
}

// =====================================================================
// 1. Lexical 风格：contenteditable 根接管 paste 并 preventDefault
// =====================================================================
{
    label('富文本编辑器接管 paste');
    const { document } = installDom();

    const root = document.createElement('div', {
        editable: true,
        attributes: { contenteditable: 'true' },
    });
    root.addEventListener('paste', (ev: any) => {
        ev.preventDefault();
        root.textNodes.push(ev.clipboardData.getData('text/plain'));
    });

    const ok = injectTextScript(TEXT, null, null);

    check('返回 true', ok, true);
    check('文本进入编辑器模型', root.textContent, TEXT);
    check('没有退回 execCommand', document.execCalls.length, 0);
    check('焦点落在编辑器根上', root.focusCount > 0, true);
}

// =====================================================================
// 2. 编辑器不接管 paste → 退到 execCommand
// =====================================================================
{
    label('编辑器不接管 paste，退到 execCommand');
    const { document } = installDom();

    const root = document.createElement('div');
    root.setAttribute('contenteditable', 'true');
    root.editable = true;

    document.execHandler = (el: any, text: string) => {
        el.textNodes.push(text);
        return true;
    };

    const ok = injectTextScript(TEXT, null, null);

    check('返回 true', ok, true);
    check('执行了 execCommand', document.execCalls.length, 1);
    check('cmd 是 insertText', document.execCalls[0].cmd, 'insertText');
    check('文本只出现一次', root.textContent, TEXT);
}

// =====================================================================
// 3. textarea：必须走原型 setter（React 受控组件）
// =====================================================================
{
    label('textarea 走原型 setter');
    const { document } = installDom();

    const ta = document.createElement('textarea');

    const ok = injectTextScript(TEXT, null, null);

    check('返回 true', ok, true);
    check('经过原型 setter 写入', document.valueWrites.length, 1);
    check('写入值是注入文本', document.valueWrites[0].value, TEXT);
    assert(ta.events.includes('input'), '派发了 input 事件');
    assert(ta.events.includes('change'), '派发了 change 事件');
}

// =====================================================================
// 4. 拖拽落点命中编辑器子节点 → 归一到 contenteditable 根
// =====================================================================
{
    label('落点命中子节点，归一化到编辑器根');
    const { document } = installDom();

    const root = document.createElement('div');
    root.setAttribute('contenteditable', 'true');
    root.editable = true;

    const inner = document.createElement('span');
    root.appendChild(inner);

    let pasteSeenOn = '';
    root.addEventListener('paste', (ev: any) => {
        pasteSeenOn = 'root';
        ev.preventDefault();
        root.textNodes.push(ev.clipboardData.getData('text/plain'));
    });
    inner.addEventListener('paste', () => { pasteSeenOn = 'inner'; });

    document.pointTarget = inner;

    const ok = injectTextScript(TEXT, 120, 240);

    check('返回 true', ok, true);
    check('paste 在编辑器根上处理', pasteSeenOn, 'root');
    check('文本进入编辑器模型', root.textContent, TEXT);
}

// =====================================================================
// 5. 没有可编辑目标 → false（上层降级到剪贴板）
// =====================================================================
{
    label('无可用输入框');
    const { document } = installDom();

    document.createElement('div');
    document.createElement('span');

    const ok = injectTextScript(TEXT, null, null);

    check('返回 false', ok, false);
}

// =====================================================================
// 6. 已有内容时必须追加，不能替换
// =====================================================================
{
    label('已有内容时追加而非替换');
    const { document, lastRange } = installDom();

    const root = document.createElement('div');
    root.setAttribute('contenteditable', 'true');
    root.editable = true;
    root.textNodes.push('原有内容');

    root.addEventListener('paste', (ev: any) => {
        ev.preventDefault();
        root.textNodes.push(ev.clipboardData.getData('text/plain'));
    });

    const ok = injectTextScript(TEXT, null, null);
    const range = lastRange();

    check('返回 true', ok, true);
    check('两段内容都在', root.textContent, '原有内容' + TEXT);
    check('光标被 collapse 到末尾', range?.collapsedTo, 'end');
}

// =====================================================================
// 7. 只读区域里的可编辑元素不应被选中
// =====================================================================
{
    label('排除只读容器内的可编辑元素');
    const { document } = installDom();

    const readonly = document.createElement('div');
    readonly.setAttribute('readonly', 'true');

    const inside = document.createElement('div');
    inside.setAttribute('contenteditable', 'true');
    inside.editable = true;
    readonly.appendChild(inside);

    const ok = injectTextScript(TEXT, null, null);

    check('返回 false（候选被排除）', ok, false);
}

summary('dsh-bridge 注入');
