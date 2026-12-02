/**
 * 系统文件选择器的验收测试
 *
 * 面板不上手填路径了，用户能拿到程序路径的唯一通道就是这里，所以两件事必须钉住：
 *   1. **macOS 的对话框不能带 filters** —— 带了 `.app` 会变灰选不中，
 *      而 mac 用户最自然的动作就是选 `.app`；
 *   2. 宿主不给答案（版本不支持、通道被拦）时要有可操作的原因，
 *      而不是安静地什么都不发生。
 *
 * 这些用例都靠注入 `require` 跑，不需要真的弹出对话框。
 */
const { check, assert, summary } = await import('./fake-dom.ts');

const { buildDialogOptions, dialogStartPath, pickAppExecutable, SIYUAN_GET } =
    await import('../../src/func/dsh-bridge/app-picker.ts');

// =====================================================================
// 1. 对话框参数
// =====================================================================
console.log('\n\x1b[1m▸ 对话框参数：平台差异只在 filters 上\x1b[0m');
{
    const win = buildDialogOptions('win32', 'D:\\deepseek-harness');
    check('走宿主的通用通道', win.cmd, 'showOpenDialog');
    check('只允许选文件', win.properties.includes('openFile'), true);
    check('win32 默认过滤 exe', win.filters?.[0]?.extensions, ['exe']);
    check('win32 仍可选所有文件', win.filters?.at(-1)?.extensions, ['*']);
    check('win32 带上起始目录', win.defaultPath, 'D:\\deepseek-harness');

    const mac = buildDialogOptions('darwin');
    check('macOS 必须不带 filters（否则 .app 选不中）', mac.filters, undefined);
    check('macOS 其余参数与 Windows 一致', mac.properties, win.properties);
    check('macOS 没有起始目录时不传该字段', 'defaultPath' in mac, false);

    const other = buildDialogOptions('linux');
    check('其它平台不过滤', other.filters, undefined);

    check('三平台共用同一个去重键', [win, mac, other].map((o) => o.singleton),
        ['dsh-app-executable', 'dsh-app-executable', 'dsh-app-executable']);
}

console.log('\n\x1b[1m▸ 对话框起始位置：mac 不能钻进包里去\x1b[0m');
{
    check('没选过就不给起始位置', dialogStartPath('', 'win32'), undefined);
    check('Windows 直接给当前 exe（对话框会选中它）',
        dialogStartPath('D:\\dsh\\DeepSeek Harness.exe', 'win32'), 'D:\\dsh\\DeepSeek Harness.exe');
    check('mac 的 .app 原样作为起始位置',
        dialogStartPath('/Applications/DeepSeek Harness.app', 'darwin'),
        '/Applications/DeepSeek Harness.app');
    check('mac 的包内二进制回退到包本身',
        dialogStartPath('/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness', 'darwin'),
        '/Applications/DeepSeek Harness.app');
}

// =====================================================================
// 2. 选择结果
// =====================================================================
console.log('\n\x1b[1m▸ 选择结果：原样取第一个路径，取消返回 null\x1b[0m');

/** 造一个只实现 ipcRenderer.invoke 的 require 替身 */
const fakeRequire = (answer: any, calls: any[] = []) => (id: string) => {
    if (id !== 'electron') return undefined;
    return {
        ipcRenderer: {
            invoke: async (channel: string, payload: any) => {
                calls.push({ channel, payload });
                if (answer instanceof Error) throw answer;
                return answer;
            },
        },
    };
};

{
    const calls: any[] = [];
    const picked = await pickAppExecutable({
        require: fakeRequire({ canceled: false, filePaths: ['D:\\deepseek-harness\\DeepSeek Harness.exe'] }, calls),
        platform: 'win32',
        defaultPath: 'D:\\deepseek-harness',
    });
    check('拿到选中的路径', picked, { kind: 'picked', path: 'D:\\deepseek-harness\\DeepSeek Harness.exe' });
    check('用的是宿主的通用通道', calls[0]?.channel, SIYUAN_GET);
    check('载荷告诉宿主开打开对话框', calls[0]?.payload?.cmd, 'showOpenDialog');
    check('起始目录透传', calls[0]?.payload?.defaultPath, 'D:\\deepseek-harness');

    const canceled = await pickAppExecutable({
        require: fakeRequire({ canceled: true, filePaths: [] }), platform: 'win32',
    });
    check('取消不是错误', canceled, { kind: 'picked', path: null });

    const empty = await pickAppExecutable({
        require: fakeRequire({ canceled: false, filePaths: ['  '] }), platform: 'win32',
    });
    check('空串按取消处理', empty, { kind: 'picked', path: null });

    const mac = await pickAppExecutable({
        require: fakeRequire({ canceled: false, filePaths: ['/Applications/DeepSeek Harness.app'] }),
        platform: 'darwin',
    });
    check('mac 的 .app 原样返回（展开交给探测侧）', mac,
        { kind: 'picked', path: '/Applications/DeepSeek Harness.app' });
}

// =====================================================================
// 3. 失败路径：都必须给出下一步
// =====================================================================
console.log('\n\x1b[1m▸ 失败路径：说清原因，不留白屏\x1b[0m');
{
    const noRequire = await pickAppExecutable({});
    check('没有 window.require 时失败', noRequire.kind, 'failed');
    assert(/桌面端/.test((noRequire as any).reason ?? ''), '提示这不是桌面端');

    const noElectron = await pickAppExecutable({ require: () => ({}), platform: 'win32' });
    check('拿不到 ipcRenderer 时失败', noElectron.kind, 'failed');
    assert(/Electron/.test((noElectron as any).reason ?? ''), '提示 Electron 接口不可用');

    const thrown = await pickAppExecutable({
        require: fakeRequire(new Error('No handler registered for siyuan-get')), platform: 'win32',
    });
    check('宿主通道被拦时失败', thrown.kind, 'failed');
    assert(/No handler registered/.test((thrown as any).reason ?? ''), '把底层原因带出来');

    const noPaths = await pickAppExecutable({ require: fakeRequire({}), platform: 'win32' });
    check('宿主没给 filePaths 时失败', noPaths.kind, 'failed');
    assert(/自动探测/.test((noPaths as any).reason ?? ''), '指出还能用自动探测');
}

summary('DSH 程序选择器');
