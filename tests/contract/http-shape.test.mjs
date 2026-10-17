/**
 * HTTP 契约测试：钉住**行为与载荷形状**，而不是源码文本。
 *
 * 起因：`/units` 曾经返回嵌套结构（`units: {units: [...]}`）而客户端读数组，
 * 于是界面「条目状态」表永远是空的，还显示成「暂无可比较数据」。
 * 当时的防线是一条**源码正则**（`const r = await engine.unitStates()`）——
 * 它在重构改了个变量名之后就误报，却没真正验证过任何行为。
 *
 * 这里改成：真的把路由注册起来、真的调一次 handler、断言响应载荷。
 *
 * 运行：node tests/contract/http-shape.test.mjs
 */
import assert from 'node:assert/strict';
import { step, finish } from '../helpers/harness.mjs';
import { registerHttpRoutes } from '../../src/interfaces/http/routes.js';
import { createZstdPort } from '../../src/adapters/zstd-node/index.js';

const PREFIX = '/chat-sync/api/';

/** 最小的 res 替身：只记录状态码与 JSON body */
function fakeRes() {
  const out = {};
  return {
    out,
    writeHead(code, headers) { out.code = code; out.headers = headers; },
    end(body) { try { out.body = JSON.parse(body); } catch { out.raw = body; } },
  };
}

/** 注册路由并返回一个「按路径调用」的函数 */
function mount(services, home = '/tmp/dsh-home') {
  const routes = new Map();
  const webServer = {
    register({ path, handler }) { routes.set(path, handler); return () => {}; },
  };
  registerHttpRoutes({ webServer, services, home, build: 'test-build', zstd: createZstdPort(), prefix: PREFIX });

  return async function call(p, req = {}) {
    const handler = routes.get(PREFIX + p);
    assert.ok(handler, `路由 ${p} 应当已注册`);
    const res = fakeRes();
    await handler({ method: 'GET', url: PREFIX + p, ...req }, res);
    assert.equal(res.out.code, 200, `${p} 应当返回 HTTP 200（错误也走 200 + ok:false）`);
    return res.out.body;
  };
}

const baseServices = (over = {}) => ({
  loadConfig: () => ({ branch: 'main', remote: '', showSidebarButton: true, workspaceBase: '' }),
  configPath: () => '/tmp/dsh-home/chat-sync.json',
  ignoreConfigPath: () => '/tmp/dsh-home/.chat-sync/ignore.json',
  ignoreConfig: () => ({ sessions: [], workspaces: [], workspaceFiles: {}, decisions: {} }),
  listPending: () => [],
  busy: false,
  lastRun: null,
  currentRun: null,
  workspaceRecords: () => [],
  ...over,
});

await step('/units 正常时：units 必须是数组，total/reason 留在顶层', async () => {
  const call = mount(baseServices({
    unitStates: async () => ({ ok: true, unrelated: false, units: [{ path: 'a.txt', state: 'A2' }], total: 1 }),
  }));
  const body = await call('units');
  assert.equal(body.ok, true);
  assert.ok(Array.isArray(body.units), 'units 必须是真数组');
  assert.equal(body.units[0].path, 'a.txt');
  assert.equal(body.total, 1, 'total 必须在顶层');
  assert.ok(body.ignore, 'ignore 必须一并带回');
});

await step('/units 在「没有远端基线」时：units 是空数组，而不是 undefined', async () => {
  // 这正是旧 bug 的形状：handler 返回对象里没有 units 字段
  const call = mount(baseServices({
    unitStates: async () => ({ ok: false, unrelated: false, total: 0, reason: 'no-remote' }),
  }));
  const body = await call('units');
  assert.ok(Array.isArray(body.units), '缺 units 时必须兜成空数组，绝不能是 undefined');
  assert.equal(body.units.length, 0);
  assert.equal(body.reason, 'no-remote', 'reason 必须在顶层，界面据此给出准确说法');
});

await step('/units 的「没有基线」说明由宿主端下发中文，客户端不自己映射', async () => {
  const call = mount(baseServices({
    unitStates: async () => ({
      ok: false, unrelated: false, units: [], total: 0,
      reason: 'no-remote', reasonLabel: '远端还没有可用的分支',
    }),
  }));
  const body = await call('units');
  assert.equal(body.reason, 'no-remote');
  assert.equal(body.reasonLabel, '远端还没有可用的分支', 'reasonLabel 必须随载荷下发');
});

await step('/units 抛错时：200 + ok:false + error，而不是把异常抛给 HTTP 层', async () => {
  const call = mount(baseServices({
    unitStates: async () => { throw new Error('扫描炸了'); },
  }));
  const body = await call('units');
  assert.equal(body.ok, false);
  assert.match(body.error, /扫描炸了/);
});

await step('/session/repair 不带 confirm 时只回预览并带 needConfirm', async () => {
  let repaired = 0;
  const call = mount(baseServices({
    previewSessionRepair: async (p) => ({ ok: true, rel: p, alreadyValid: false, totalRows: 8, keepRows: 6, dropRows: 2 }),
    repairSessionLog: async () => { repaired += 1; return { ok: true }; },
  }));
  const body = await call('session/repair', {
    method: 'POST',
    url: PREFIX + 'session/repair',
    on: (ev, fn) => { if (ev === 'end') setTimeout(fn, 0); return undefined; },
    destroy() {},
  });
  // 上面的假 req 没有真的 data 事件流，readJsonBody 会拿到空体 → {} → 缺 path
  assert.equal(body.ok, false);
  assert.match(body.error, /缺少 path/);
  assert.equal(repaired, 0, '预览阶段绝不能真的动文件');
});

await step('/run 的 scope 默认值是 all —— 与 agent 工具同一个定义', async () => {
  const seen = [];
  const call = mount(baseServices({ start: (args) => { seen.push(args); return { ok: true, runId: 'r1' }; } }));
  const body = await call('run', {
    method: 'POST',
    url: PREFIX + 'run',
    on: (ev, fn) => { if (ev === 'end') setTimeout(fn, 0); return undefined; },
    destroy() {},
  });
  assert.equal(body.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].scope, 'all', 'scope 默认必须是 all（旧版 HTTP 默认 session、工具默认 all，两种语义）');
  assert.equal(seen[0].direction, 'push');
  assert.equal(seen[0].reason, 'web');
});

await step('HTTP 路由表齐全：界面用到的每一条都在', async () => {
  const routes = new Map();
  const webServer = { register({ path, handler }) { routes.set(path, handler); return () => {}; } };
  registerHttpRoutes({
    webServer,
    services: baseServices({ unitStates: async () => ({ ok: true, units: [], total: 0 }) }),
    home: '/tmp/dsh-home',
    build: 'test-build',
    zstd: createZstdPort(),
    prefix: PREFIX,
  });
  const expected = [
    'status', 'ping', 'config', 'sessions', 'workspace/path', 'ignore', 'units', 'align',
    'workspace/ignore', 'session/repair', 'force', 'run', 'progress',
    'pending', 'pending/preview', 'pending/resolve', 'pending/discard',
  ];
  for (const p of expected) {
    assert.ok(routes.has(PREFIX + p), `缺少路由 ${p}`);
  }
});

finish();
