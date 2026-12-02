/**
 * RPC 服务：页面里的同步 XHR 打到这里，转成 Node 侧的真实操作。
 *
 * 三条路由：
 *   POST /rpc      —— 同步调用（面板在点击处理器里读文件、探测、spawn）
 *   GET  /probe    —— 异步探测的轮询通道（存活探测要真发网络请求）
 *   GET  其它      —— 返回调用方给的 HTML，用作页面的启动地址
 */
import { createServer } from 'node:http';

import { HANDLERS, probeJobs, setCurrentHome } from './handlers.mjs';
import { buildRequireSource } from './client-source.mjs';

const json = (res, payload, status = 200) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(payload));
};

/**
 * @param {object} options
 * @param {string} options.hostDir  页面里 `os.homedir()` 返回的目录（临时 home）
 * @param {() => string} options.pageBuilder  非 RPC 请求返回的 HTML
 * @param {number} [options.port]   0 = 随机
 */
export async function startRpcServer({ hostDir, pageBuilder, port = 0 }) {
    setCurrentHome(hostDir);

    const server = createServer((req, res) => {
        // 页面在思源的 origin（如 :6806）上，RPC 在另一个端口 → 跨源。
        // 同步 XHR 不能做预检，所以请求体走 text/plain（简单请求），只靠 CORS 头放行。
        res.setHeader('access-control-allow-origin', '*');
        res.setHeader('access-control-allow-headers', '*');
        res.setHeader('access-control-allow-methods', 'POST, OPTIONS');

        if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
        }

        if (req.method === 'POST' && req.url === '/rpc') {
            let body = '';
            req.on('data', (chunk) => { body += chunk; });
            req.on('end', async () => {
                let payload;
                try { payload = JSON.parse(body || '{}'); } catch { payload = {}; }
                const handler = HANDLERS[payload.op];
                if (!handler) {
                    json(res, { ok: false, error: `unknown op: ${payload.op}` });
                    return;
                }
                try {
                    // handler 可能是异步的（存活探测要真发网络请求）
                    json(res, { ok: true, value: await handler(payload.args ?? []) });
                } catch (error) {
                    json(res, { ok: false, error: String(error?.message ?? error), code: error?.code });
                }
            });
            return;
        }

        if (req.method === 'GET' && req.url?.startsWith('/probe')) {
            const jobId = new URL(req.url, 'http://127.0.0.1').searchParams.get('job');
            const job = probeJobs.get(jobId);
            if (!job) {
                json(res, { ok: false, error: 'unknown job' });
                return;
            }
            if (!job.done) {
                json(res, { ok: true, value: { pending: true } });
                return;
            }
            probeJobs.delete(jobId);
            json(res, { ok: true, value: job.result });
            return;
        }

        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(pageBuilder());
    });

    await new Promise((done) => server.listen(port, '127.0.0.1', done));
    const actualPort = server.address().port;
    return {
        port: actualPort,
        /** 注入到页面里的工厂源码：产出基于同步 XHR 的 require 替身 */
        requireFactorySource: buildRequireSource(actualPort, hostDir),
        close: () => new Promise((done) => server.close(done)),
    };
}
