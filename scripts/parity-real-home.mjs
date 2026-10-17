/**
 * 行为等价性对拍：同一个 DSH HOME，**旧引擎**与**新引擎**的只读结果必须一致。
 *
 * 为什么需要它：单测与集成测试用的都是我们自己造的夹具。真实数据里有 51 个会话、
 * 13 个工作区、几百兆历史 —— 那才是"重构有没有改变判定"的真正考验。
 *
 * 只跑**只读**操作（status / unitStates / loadConfig / listPending / localSessions /
 * workspaceRecords / 工作区路径解析），不写任何文件、不 fetch、不 push。
 *
 * 用法：
 *   node scripts/parity-real-home.mjs                 # 默认对比 ~/.dsh
 *   node scripts/parity-real-home.mjs --home /path/x  # 指定 HOME
 *   node scripts/parity-real-home.mjs --verbose       # 打印每一条差异
 *
 * 旧引擎默认取同级目录的 `dsh-chat-sync/lib/engine.js`，可用 --old 覆盖。
 * 旧目录不存在时**跳过**（退出码 0），因为它是迁移期工具，不是长期依赖。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const argOf = (name, dflt = null) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const VERBOSE = argv.includes('--verbose');

const here = path.dirname(new URL(import.meta.url).pathname);
const HOME = path.resolve(argOf('--home', path.join(os.homedir(), '.dsh')));
const OLD_ENGINE = path.resolve(argOf('--old', path.join(here, '..', '..', 'dsh-chat-sync', 'lib', 'engine.js')));

if (!fs.existsSync(HOME)) {
  console.log(`跳过：找不到 DSH HOME ${HOME}`);
  process.exit(0);
}
if (!fs.existsSync(OLD_ENGINE)) {
  console.log(`跳过：找不到旧引擎 ${OLD_ENGINE}（迁移完成后这个脚本会自然失效）`);
  process.exit(0);
}

const { SyncEngine } = await import(pathToFileURL(OLD_ENGINE).href);
const { createEngine } = await import('../src/composition/create-engine.js');

const quiet = () => {};
const oldEngine = new SyncEngine(HOME, {}, quiet);
const newEngine = createEngine({ home: HOME, overrides: {}, log: quiet });

let failures = 0;
const report = (name, diffs) => {
  if (!diffs.length) {
    console.log(`  ✓ ${name}`);
    return;
  }
  failures += 1;
  console.log(`  ✗ ${name}（${diffs.length} 处差异）`);
  for (const d of diffs.slice(0, VERBOSE ? 999 : 8)) console.log(`      ${d}`);
  if (diffs.length > 8 && !VERBOSE) console.log(`      …还有 ${diffs.length - 8} 处（--verbose 看全部）`);
};

/** 深度比较两个 JSON 值，返回可读的差异描述 */
function diff(label, a, b, out = []) {
  const sa = JSON.stringify(a);
  const sb = JSON.stringify(b);
  if (sa === sb) return out;
  if (a && b && typeof a === 'object' && typeof b === 'object'
      && Array.isArray(a) === Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) diff(`${label}.${k}`, a[k], b[k], out);
    return out;
  }
  out.push(`${label}: 旧=${sa} 新=${sb}`);
  return out;
}

console.log(`对拍 HOME = ${HOME}`);
console.log(`旧引擎   = ${path.relative(process.cwd(), OLD_ENGINE)}`);
console.log('');

/* ---------- 1. 配置合并 ---------- */
{
  const a = oldEngine.loadConfig();
  const b = newEngine.loadConfig();
  report('loadConfig（默认值 < 旧 dsh-sync.json < chat-sync.json < 插件参数）', diff('config', a, b));
}

/* ---------- 2. 本机忽略与待裁决 ---------- */
{
  const a = oldEngine.ignoreConfig();
  const b = newEngine.ignoreConfig();
  report('ignoreConfig（本机专属：忽略清单 + 已记裁决）', diff('ignore', a, b));
}

{
  const norm = (list) => list.map((p) => ({
    id: p.id,
    createdAt: p.createdAt,
    conflicts: (p.conflicts || []).map((c) => ({
      id: c.id, repo: c.repo, path: c.path, reason: c.reason, side: c.side,
    })).sort((x, y) => String(x.id).localeCompare(String(y.id))),
  })).sort((x, y) => String(x.id).localeCompare(String(y.id)));
  const a = norm(oldEngine.listPending());
  const b = norm(newEngine.listPending());
  report(`listPending（${a.length} 条待裁决记录）`, diff('pending', a, b));
}

/* ---------- 3. 会话扫描 ---------- */
{
  const norm = (list) => list.map((s) => ({
    id: s.id, title: s.title, slug: s.slug, relLog: s.relLog,
    workspaceId: s.workspaceId, size: s.size, headerOk: s.headerOk,
  })).sort((x, y) => String(x.id).localeCompare(String(y.id)));
  const a = norm(oldEngine.localSessions());
  const b = norm(newEngine.localSessions());
  report(`localSessions（${a.length} 个本机会话）`, diff('sessions', a, b));
}

/* ---------- 4. 工作区登记与路径解析 ---------- */
{
  const a = oldEngine.workspaceRecords();
  const b = newEngine.workspaceRecords();
  report(`workspaceRecords（${a.length} 个工作区）`, diff('workspaces', a, b));

  const cfg = newEngine.loadConfig();
  const diffs = [];
  for (const ws of a) {
    const ra = oldEngine.resolveWorkspacePath(ws, cfg);
    const rb = newEngine.resolveWorkspacePath(ws, cfg);
    diffs.push(...diff(`ws[${ws.id}].path`, ra, rb));
  }
  report('resolveWorkspacePath（每个工作区：覆盖 → workspaceBase → 记录 → 主目录重映射）', diffs);
}

/* ---------- 5. 逐单元状态（最复杂的只读路径） ---------- */
{
  const norm = (r) => (r.ok
    ? {
      ok: true,
      total: r.total,
      unrelated: Boolean(r.unrelated),
      units: (r.units || []).map((u) => ({
        path: u.path, state: u.state, stateLabel: u.stateLabel, kind: u.kind,
        sessionId: u.sessionId, title: u.title, muted: u.muted,
        pending: u.pending, needsDecision: u.needsDecision,
      })),
    }
    : { ok: false, reason: r.reason, units: [], total: r.total });
  const a = norm(await oldEngine.unitStates());
  const b = norm(await newEngine.unitStates());
  report(`unitStates（${a.total ?? 0} 个单元，逐条状态）`, diff('units', a, b));
}

/* ---------- 6. 状态视图（去掉运行态与网络探测） ---------- */
{
  const pick = (s) => ({
    home: s.home,
    remote: s.remote,
    branch: s.branch,
    proxy: s.proxy,
    autoRepo: s.autoRepo,
    repoName: s.repoName,
    workspaceBase: s.workspaceBase,
    showSidebarButton: s.showSidebarButton,
    pending: (s.pending || []).map((p) => ({ id: p.id, count: p.count })),
    repo: s.repo,
    localSessionCount: s.localSessionCount,
    remoteSessionCount: s.remoteSessionCount,
    workspaces: (s.workspaces || []).map((w) => ({
      id: w.id, title: w.title, path: w.path, recordedPath: w.recordedPath,
      pathSource: w.pathSource, exists: w.exists, sessionCount: w.sessionCount,
    })),
    scanError: s.scanError || null,
  });
  const a = pick(await oldEngine.status());
  const b = pick(await newEngine.status());
  report('status（仓库 / 会话统计 / 工作区 / 待裁决，去掉运行态与 gh 探测）', diff('status', a, b));
}

console.log('');
if (failures) {
  console.log(`${failures} 组不一致 —— 重构改变了只读判定，请按上面列出的字段逐项排查。`);
  process.exit(1);
}
console.log('全部一致：新引擎在真实数据上的只读判定与旧引擎逐字段相同。');
