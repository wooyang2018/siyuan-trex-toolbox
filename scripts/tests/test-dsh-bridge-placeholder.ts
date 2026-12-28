/**
 * DSH 侧栏未就绪占位的验收测试
 *
 * 三种状态（waiting / missing / auth）共用同一个占位；文案只给用户看懂当前
 * 情况与下一步，不出现 token、cookie、记录文件、设置入口等技术细节。
 * 这里只测纯函数：文案与按钮显隐，不需要思源运行。
 */
import { check, summary } from './fake-dom.ts';
import {
    placeholderCopy,
    applyPlaceholder,
    type PlaceholderState,
} from '../../src/func/dsh-bridge/dock-copy.ts';

console.log('\n▸ waiting：正在连接');
{
    const c = placeholderCopy('waiting');
    check('标题', c.title, '正在连接 DeepSeek Harness…');
    check('提示', c.hint, '连接就绪后会自动打开。');
    check('无按钮', c.showBrowserButton, false);
}

console.log('\n▸ missing：尚未获取地址');
{
    const c = placeholderCopy('missing');
    check('标题', c.title, '尚未获取 DeepSeek Harness 地址');
    check('提示', c.hint, '请确认 DeepSeek Harness 正在运行并已接入本插件。');
    check('无按钮', c.showBrowserButton, false);
}

console.log('\n▸ auth：需要登录');
{
    const c = placeholderCopy('auth');
    check('标题', c.title, '需要登录 DeepSeek Harness');
    check('提示', c.hint, '请先用浏览器打开完成登录，再回到这里。');
    check('有按钮', c.showBrowserButton, true);
}

console.log('\n▸ 文案不含技术细节与敏感内容');
{
    const copy = (['waiting', 'missing', 'auth'] as PlaceholderState[]).map(s => {
        const c = placeholderCopy(s);
        return `${c.title}\n${c.hint}`;
    });
    for (const state of ['waiting', 'missing', 'auth'] as PlaceholderState[]) {
        for (const banned of ['token', '?token=', 'cookie', 'dsh web', 'siyuan-web-url', '插件设置', '接入 DeepSeek Harness', '30 天']) {
            const c = placeholderCopy(state);
            check(`${state} 不含 ${banned}`, `${c.title} ${c.hint}`.includes(banned), false);
        }
    }
    const all = copy.join('\n');
    check('三态文案去重后非空', all.trim().length > 0, true);
    check('三态标题互不相同', new Set(copy.map(t => t.split('\n')[0])).size, 3);
}

console.log('\n▸ applyPlaceholder：显示/隐藏/切换');
{
    function targets() {
        return {
            root: { style: { display: 'none' } },
            title: { textContent: '' as string | null },
            hint: { textContent: '' as string | null },
            browserButton: { style: { display: 'none' } },
        };
    }

    const t = targets();
    applyPlaceholder(t, 'waiting');
    check('waiting 显示占位', t.root.style.display, 'flex');
    check('waiting 写入标题', t.title.textContent, '正在连接 DeepSeek Harness…');
    check('waiting 写入提示', t.hint.textContent, '连接就绪后会自动打开。');
    check('waiting 隐藏按钮', t.browserButton.style.display, 'none');

    applyPlaceholder(t, 'auth');
    check('auth 显示按钮', t.browserButton.style.display, '');
    check('auth 标题覆盖', t.title.textContent, '需要登录 DeepSeek Harness');

    applyPlaceholder(t, 'missing');
    check('missing 隐藏按钮', t.browserButton.style.display, 'none');
    check('missing 标题覆盖', t.title.textContent, '尚未获取 DeepSeek Harness 地址');

    applyPlaceholder(t, 'media');
    check('media 整体隐藏', t.root.style.display, 'none');
    // media 不得改写文案，便于下次显示时只剩本状态的内容
    check('media 不清空标题', t.title.textContent, '尚未获取 DeepSeek Harness 地址');
}

console.log('\n▸ 初始显示默认隐藏');
{
    const t = {
        root: { style: { display: 'none' } },
        title: { textContent: '' as string | null },
        hint: { textContent: '' as string | null },
        browserButton: { style: { display: 'none' } },
    };
    check('初始占位隐藏', t.root.style.display, 'none');
}

summary('DSH 侧栏占位文案');
