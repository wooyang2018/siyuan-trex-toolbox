/**
 * `siyuan-reference` 提示词段的验收测试
 *
 * 这段文本会被拼进系统提示，错了只能靠读模型输出来发现，所以在这里钉住三件事：
 * 段契约（name/order/interpolate）、四条规则各自的关键词在不在、以及它仍然是
 * 纯英文纯文本（不能混进 markdown 记号，那会被提示词渲染器当成结构）。
 */
import { check, assert, summary } from './fake-dom.ts';

const { inject, apply } = await import('../../dsh-bundle/reference/index.js');

let captured = null;
const ctx = {
    systemPrompt: { section: (section) => { captured = section; } },
    // effect 拿到的是「返回撤销函数」的工厂；自检只要求它立即执行一次
    effect: (fn) => fn(),
};

apply(ctx);

console.log('\n\x1b[1m▸ 段契约\x1b[0m');
check('inject 只声明 systemPrompt', inject, ['systemPrompt']);
check('name', captured?.name, 'siyuan-reference');
check('order', captured?.order, 60);
check('interpolate', captured?.interpolate, false);
assert(typeof captured?.text === 'string' && captured.text.length > 200, 'text 是一段非空说明');

console.log('\n\x1b[1m▸ 四条规则的关键词都在\x1b[0m');
for (const token of ['siyuan-block', 'get_kramdown', 'mcp__siyuan__block', 'selection']) {
    assert(captured.text.includes(token), `text 包含 ${token}`);
}
assert(/not the content/i.test(captured.text), '声明引用不是内容');
assert(/is an error|are an error/i.test(captured.text), '声明未读就断言属错误');
assert(/asking the user to paste/i.test(captured.text), '要求自己取正文而非让用户粘贴');
assert(/doc=|anchor=/.test(captured.text), 'doc/anchor 只用于定位');

console.log('\n\x1b[1m▸ 提示词文本保持纯文本英文\x1b[0m');
assert(!/[*`#]|^\s*[-+]\s|\]\(/m.test(captured.text), '没有 markdown 记号（粗体/代码块/标题/列表/链接）');
assert([...captured.text].every(ch => ch.charCodeAt(0) < 128), '全部字符是 ASCII（无中文）');

summary('siyuan-reference 读法约定');
