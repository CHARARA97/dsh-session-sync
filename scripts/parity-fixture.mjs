/**
 * 真实数据上的**状态判定对拍**：用真的会话日志造出 A2 / A3 / A4 / A6 / A9 五种状态，
 * 再让旧引擎与新引擎各自判定，逐条比较。
 *
 * 为什么单独一个脚本：`parity-real-home.mjs` 只能跑只读现状，而真实仓库
 * `HEAD == origin/main`（0 个单元）—— 它证明"没坏"，但**没有走到分类逻辑**。
 * 真正的风险在"两边都改"这种分支上，所以这里把分歧造出来再比。
 *
 * 用的是**从真实 `~/.dsh` 拷出来的会话日志**：真表头、真 seq、真 zstd 帧。
 * 追加事件时按 DSH 的做法**追加一个新帧**（不是重编码整个文件），
 * 顺便验证多帧解码在真实帧 + 合成帧混排时仍然一致。
 *
 * 用法：node scripts/parity-fixture.mjs [--keep]
 *   --keep  保留临时目录，便于排查
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { createZstdPort } from '../src/adapters/zstd-node/index.js';
import { decodeSessionLog } from '../src/domain/session-log.js';
import { SESSION_LOG_RE } from '../src/shared/dsh-layout.js';

const here = path.dirname(new URL(import.meta.url).pathname);
const REAL_HOME = path.join(os.homedir(), '.dsh');
const OLD_ENGINE = path.resolve(here, '..', '..', 'dsh-chat-sync', 'lib', 'engine.js');
const KEEP = process.argv.includes('--keep');

if (!fs.existsSync(OLD_ENGINE)) {
  console.log(`跳过：找不到旧引擎 ${OLD_ENGINE}`);
  process.exit(0);
}
if (!fs.existsSync(path.join(REAL_HOME, 'sessions'))) {
  console.log(`跳过：${REAL_HOME} 里没有真实会话日志`);
  process.exit(0);
}

const zstd = createZstdPort();
const { SyncEngine } = await import(pathToFileURL(OLD_ENGINE).href);
const { createEngine } = await import('../src/composition/create-engine.js');

/* ================= 工具 ================= */

const git = (home, ...args) => execFileSync('git', args, {
  cwd: home,
  encoding: 'utf8',
  env: {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'parity', GIT_AUTHOR_EMAIL: 'parity@localhost',
    GIT_COMMITTER_NAME: 'parity', GIT_COMMITTER_EMAIL: 'parity@localhost',
  },
}).trim();

/** 从真实 HOME 里挑两份会话日志（优先小的，省时间） */
function pickRealSessionLogs(n = 2) {
  const found = [];
  const root = path.join(REAL_HOME, 'sessions');
  for (const slug of fs.readdirSync(root)) {
    const slugDir = path.join(root, slug);
    if (!fs.statSync(slugDir).isDirectory()) continue;
    for (const id of fs.readdirSync(slugDir)) {
      const dir = path.join(slugDir, id);
      if (!fs.statSync(dir).isDirectory()) continue;
      for (const name of fs.readdirSync(dir)) {
        if (!SESSION_LOG_RE.test(name)) continue;
        const abs = path.join(dir, name);
        const st = fs.statSync(abs);
        found.push({ slug, id, name, abs, size: st.size });
      }
    }
  }
  found.sort((a, b) => a.size - b.size);
  return found.slice(0, n);
}

/** 在会话日志末尾追加一个合法事件（**新帧**，与 DSH 的追加方式一致） */
function appendEventTo(buf, text) {
  const decoded = decodeSessionLog(buf, zstd);
  if (!decoded) throw new Error('无法解码这份真实会话日志');
  const lastSeq = decoded.parsed.reduce(
    (max, r) => (typeof r.seq === 'number' && r.seq > max ? r.seq : max), -1,
  );
  const row = {
    type: 'user/message',
    seq: lastSeq + 1,
    time: 1791000000000 + lastSeq,
    data: { content: [{ type: 'text', text }], role: 'user' },
    surfaceOp: 'append',
  };
  const frame = zstd.encode(Buffer.from(JSON.stringify(row) + '\n', 'utf8'));
  if (!frame) throw new Error('zstd 编码不可用');
  return Buffer.concat([buf, frame]);
}

/* ================= 造夹具 ================= */

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-parity-'));
const logs = pickRealSessionLogs(2);
if (logs.length < 2) {
  console.log('跳过：真实会话日志不足两份');
  process.exit(0);
}

// 1) 初始仓库：两份真实会话日志 + 两个文本文件
for (const l of logs) {
  const dir = path.join(home, 'sessions', l.slug, l.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(l.abs, path.join(dir, l.name));
}
// 每个状态一个专属文件，避免"同一份文件既是 A2 又是 A4"导致覆盖不到
fs.writeFileSync(path.join(home, 'local-only.md'), 'base\n');     // → A2（只本机改）
fs.writeFileSync(path.join(home, 'remote-only-change.md'), 'base\n'); // → A3（只远端改）
fs.writeFileSync(path.join(home, 'both.md'), 'base\n');           // → A4（两边都改）
fs.writeFileSync(path.join(home, 'doomed.md'), '# 待删除\n');      // → A9（本机删除）

git(home, 'init', '-q', '-b', 'main');
git(home, 'add', '-A');
git(home, 'commit', '-qm', 'base');
const C = git(home, 'rev-parse', 'HEAD');
git(home, 'update-ref', 'refs/remotes/origin/main', C);

const logRel = (l) => `sessions/${l.slug}/${l.id}/${l.name}`;

// 2) 本机侧改动：A2（改文本）、A6（新增）、A9（删除）、A4（会话纯追加）
fs.writeFileSync(path.join(home, 'local-only.md'), 'base\nlocal\n');
fs.writeFileSync(path.join(home, 'both.md'), 'base\nlocal\n');
fs.writeFileSync(path.join(home, 'added.md'), '# 本机新增\n');
fs.rmSync(path.join(home, 'doomed.md'));
const logA = logs[0];
const logAPath = path.join(home, logRel(logA));
const logAOriginal = fs.readFileSync(logAPath);
fs.writeFileSync(logAPath, appendEventTo(logAOriginal, '本机追加的一条事件'));
git(home, 'add', '-A');
git(home, 'commit', '-qm', 'local changes');
const C2 = git(home, 'rev-parse', 'HEAD');

// 3) 远端侧改动：用 plumbing 从 C 直接构一棵树（不碰工作树）
//    - 会话 A 追加**不同**的一条 → A4 真分叉（两边都改同一个日志）
//    - notes.md 改成另一份 → A3（仅远端改；本机也改了 → 实际是 A4 文本合并）
//    - 新增 remote-only.md → A7
const tmpIndex = path.join(home, '.parity-index');
const gi = (args, opts = {}) => execFileSync('git', args, {
  cwd: home,
  encoding: 'utf8',
  ...opts,
  env: {
    ...process.env,
    GIT_INDEX_FILE: tmpIndex,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'parity', GIT_AUTHOR_EMAIL: 'parity@localhost',
    GIT_COMMITTER_NAME: 'parity', GIT_COMMITTER_EMAIL: 'parity@localhost',
  },
}).trim();

const blobOf = (buf) => gi(['hash-object', '-w', '--stdin'], { input: buf });
const addToIndex = (mode, sha, rel) => gi(['update-index', '--add', '--cacheinfo', `${mode},${sha},${rel}`]);

gi(['read-tree', C]);
const remoteLogBuf = appendEventTo(logAOriginal, '远端追加的**另一条**事件');
addToIndex('100644', blobOf(remoteLogBuf), logRel(logA));
addToIndex('100644', blobOf(Buffer.from('base\nremote\n', 'utf8')), 'remote-only-change.md');
addToIndex('100644', blobOf(Buffer.from('base\nremote\n', 'utf8')), 'both.md');
addToIndex('100644', blobOf(Buffer.from('# 远端新增\n', 'utf8')), 'remote-only.md');
const remoteTree = gi(['write-tree']);
const C3 = gi(['commit-tree', remoteTree, '-p', C, '-m', 'remote changes']);
git(home, 'update-ref', 'refs/remotes/origin/main', C3);

/* ================= 跑两个引擎 ================= */

const quiet = () => {};
const oldEngine = new SyncEngine(home, {}, quiet);
const newEngine = createEngine({ home, overrides: {}, log: quiet });

const norm = (r) => (r.ok
  ? (r.units || []).map((u) => ({
    path: u.path, state: u.state, stateLabel: u.stateLabel, kind: u.kind,
    sessionId: u.sessionId, muted: u.muted, needsDecision: u.needsDecision,
  })).sort((a, b) => a.path.localeCompare(b.path))
  : { ok: false, reason: r.reason });

const oldUnits = norm(await oldEngine.unitStates());
const newUnits = norm(await newEngine.unitStates());

console.log(`夹具：${home}`);
console.log(`真实会话日志：${logs.length} 份（来自 ${REAL_HOME}）`);
console.log(`base=${C.slice(0, 7)} local=${C2.slice(0, 7)} remote=${C3.slice(0, 7)}`);
console.log('');

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? `  ${detail}` : ''}`);
  if (!ok) failures += 1;
};

// 关键一步：先证明夹具**真的走到了**分类逻辑，否则"两边都是空表"也会假绿
const states = new Set(newUnits.map((u) => u.state));
const expected = ['A2', 'A3', 'A4', 'A6', 'A7', 'A9'];
const missing = expected.filter((s) => !states.has(s));
check('夹具覆盖了预期状态', missing.length === 0,
  missing.length ? `缺少 ${missing.join(', ')}（实际 ${[...states].sort().join(', ')}）` : `实际 ${[...states].sort().join(', ')}`);

check('单元数量一致', oldUnits.length === newUnits.length, `旧 ${oldUnits.length} / 新 ${newUnits.length}`);

const byPath = (list) => new Map(list.map((u) => [u.path, u]));
const oldMap = byPath(oldUnits);
const newMap = byPath(newUnits);
const diffs = [];
for (const p of new Set([...oldMap.keys(), ...newMap.keys()])) {
  const a = oldMap.get(p);
  const b = newMap.get(p);
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    diffs.push(`${p}\n        旧=${JSON.stringify(a)}\n        新=${JSON.stringify(b)}`);
  }
}
check('逐路径的状态判定一致', diffs.length === 0, diffs.length ? '' : '');
for (const d of diffs) console.log(`      ${d}`);

console.log('');
if (failures) {
  console.log(`${failures} 项不一致。`);
  process.exit(1);
}
console.log('真实会话日志 + 人造分歧：新引擎的逐单元判定与旧引擎完全一致。');

if (!KEEP) {
  fs.rmSync(home, { recursive: true, force: true });
} else {
  console.log(`（已保留夹具：${home}）`);
}
