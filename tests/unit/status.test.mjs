/**
 * app 层单测：`src/app/status.js`（只读状态视图）与 `src/app/session-repair.js`
 * （会话日志修复 / 中断恢复）。
 *
 * 原则：**真的用临时目录、真的用 git、装配真的适配器**（fs / git / stores / host / zstd）。
 * 只碰本测试自己创建的临时目录，不读写真实的 ~/.dsh，也不依赖 ~/.gitconfig
 * （身份要么在仓库里 `git config`，要么由测试自己写进提交夹具）。
 * 结束前清理临时目录（`process.on('exit')` 兜底，断言失败也不留垃圾）。
 *
 * 运行：node tests/unit/status.test.mjs
 */
import fsNative from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

import { step, finish } from '../helpers/harness.mjs';

import { createFsPort } from '../../src/adapters/fs-node/index.js';
import { createGitPort } from '../../src/adapters/git-cli/index.js';
import { createStoresPort } from '../../src/adapters/stores-file/index.js';
import { createHostPort } from '../../src/adapters/host-dsh/index.js';
import { createZstdPort } from '../../src/adapters/zstd-node/index.js';
import { createReporterPort } from '../../src/adapters/reporter/index.js';

import { createStatus } from '../../src/app/status.js';
import { createSessionRepair } from '../../src/app/session-repair.js';
import { inspectSessionLog } from '../../src/domain/session-log.js';
import { sessionSlugFromCwd } from '../../src/shared/dsh-layout.js';

/* ================= 临时目录与 git 夹具 ================= */

const tmpRoot = fsNative.mkdtempSync(path.join(os.tmpdir(), 'dsh-status-'));

process.on('exit', () => {
  try { fsNative.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

/**
 * 直接用 git CLI 搭夹具（不给 git 端口加负担：端口只用于被测代码）。
 * `-c protocol.file.allow=always` 让"远端 = 本地裸仓库"在任意 git 配置下都能用；
 * 身份写在每次调用上，绝不碰用户的全局配置。
 */
function git(cwd, args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', [
      '-c', 'protocol.file.allow=always',
      '-c', 'user.name=test', '-c', 'user.email=test@localhost',
      '-c', 'commit.gpgsign=false',
      ...args,
    ], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    if (allowFail) return null;
    throw new Error(`git ${args.join(' ')} 失败：${String(e.stderr || e.message).trim()}`);
  }
}

function mkdirp(p) { fsNative.mkdirSync(p, { recursive: true }); }

const zstd = createZstdPort();
const fsPort = createFsPort();

/** 会话日志夹具：表头 + 事件行（zstd 单帧） */
function logBuffer(id, cwd, events) {
  const header = { type: 'session', version: 4, id, createdAt: 1791000000000, cwd, isSeeded: false };
  const text = [header, ...events].map((r) => JSON.stringify(r)).join('\n') + '\n';
  return zstd.encode(text);
}

const event = (seq) => ({
  type: 'user/message',
  seq,
  time: 1791000000000 + seq,
  data: { role: 'user', content: [{ type: 'text', text: 'm' + seq }] },
});

/** 在 <home>/sessions/<slug>/<id>/ 下写一份会话日志 + 一份带标题的投影缓存 */
function writeSession(home, id, cwd, events, title) {
  const slug = sessionSlugFromCwd(cwd);
  const dir = path.join(home, 'sessions', slug, id);
  mkdirp(dir);
  const rel = `sessions/${slug}/${id}/session.v4.jsonl.zstd`;
  fsNative.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), logBuffer(id, cwd, events));
  const cache = path.join(home, 'storages', 'session_projcache', 'sessions', `${id}.json`);
  mkdirp(path.dirname(cache));
  fsNative.writeFileSync(cache, JSON.stringify({
    version: 7,
    record: { identity: { cwd }, rows: { title: { ver: 1, seq: 1, val: title } } },
  }));
  return rel;
}

/** 一份装配好的 app 环境（真适配器） */
function makeEnv(home) {
  const gitPort = createGitPort({ home, getConfig: () => ({}) });
  const stores = createStoresPort({ home, fs: fsPort });
  const host = createHostPort({ home, fs: fsPort, zstd });
  const status = createStatus({
    git: gitPort, fs: fsPort, stores, host, home, userHome: os.homedir(),
    getRunState: () => ({ running: false, lastRun: null, current: null }),
  });
  const repair = createSessionRepair({
    git: gitPort, fs: fsPort, stores, home, zstd,
    progressFactory: () => createReporterPort().createLog(),
  });
  return { gitPort, stores, host, status, repair };
}

/* ================= 主夹具：一台"本机" + 一个裸远端 ================= */

const CWD_A = '/home/alice/proj';
const SLUG = sessionSlugFromCwd(CWD_A);
const S1 = 'session-aaaa1111-0000-4000-8000-000000000001';   // 双方都没改 → A1
const S2 = 'session-bbbb2222-0000-4000-8000-000000000002';   // 仅本机改 → A2
const S3 = 'session-cccc3333-0000-4000-8000-000000000003';   // 仅远端改 → A3

const HOME = path.join(tmpRoot, 'home');
const BARE = path.join(tmpRoot, 'remote.git');

function setupMainFixture() {
  mkdirp(HOME);
  git(HOME, ['init', '-b', 'main']);
  writeSession(HOME, S1, CWD_A, [event(0), event(1)], '会话一');
  writeSession(HOME, S2, CWD_A, [event(0), event(1)], '会话二');
  writeSession(HOME, S3, CWD_A, [event(0), event(1)], '会话三');

  // 工作区登记表（随仓库同步）：路径是"另一台机器"的绝对路径，用来验证 pathSource
  const wsFile = path.join(HOME, 'storages', 'workspace.json');
  mkdirp(path.dirname(wsFile));
  fsNative.writeFileSync(wsFile, JSON.stringify({
    tables: { workspaces: { wsA: { path: '/home/alice/proj', title: '项目 A', sessionIds: [S1, S2, S3] } } },
  }, null, 2));

  git(HOME, ['add', '-A']);
  git(HOME, ['commit', '-m', '初始快照']);

  // 裸远端 + 首次上传
  mkdirp(BARE);
  git(BARE, ['init', '--bare', '-b', 'main']);
  git(HOME, ['remote', 'add', 'origin', BARE]);
  git(HOME, ['push', '-q', '-u', 'origin', 'main']);

  // —— A2：仅本机改（提交进本机历史，远端不动）——
  const relS2 = `sessions/${SLUG}/${S2}/session.v4.jsonl.zstd`;
  fsNative.writeFileSync(path.join(HOME, relS2), logBuffer(S2, CWD_A, [event(0), event(1), event(2)]));
  git(HOME, ['add', '-A']);
  git(HOME, ['commit', '-m', '本机给会话二追加事件']);

  // —— A3：仅远端改（在另一个克隆里改，推给远端，再在本机 fetch）——
  const other = path.join(tmpRoot, 'other');
  git(tmpRoot, ['clone', '-q', BARE, other]);
  const relS3 = `sessions/${SLUG}/${S3}/session.v4.jsonl.zstd`;
  fsNative.writeFileSync(path.join(other, relS3), logBuffer(S3, CWD_A, [event(0), event(1), event(2)]));
  git(other, ['add', '-A']);
  git(other, ['commit', '-m', '另一台机器给会话三追加事件']);
  git(other, ['push', '-q', 'origin', 'main']);
  git(HOME, ['fetch', '-q', 'origin']);
}

setupMainFixture();

const env = makeEnv(HOME);

/* ================= 1. unitStates：逐单元状态 ================= */

await step('unitStates：A2/A3 的状态、文案、needsDecision、sessionId、title 都正确（且 units 是真数组）', async () => {
  const r = await env.status.unitStates();

  assert.equal(r.ok, true, `unitStates 失败：${r.error || r.reason}`);
  // 真实 bug 的回归断言：整对象被塞进 units 时客户端 Array.isArray 判定失败、界面永远空白。
  assert.equal(Array.isArray(r.units), true, 'units 必须是真数组（不能是 {ok, units} 这层包装对象）');
  assert.equal(r.total, 2, `基准夹具在本机/远端各只有一处改动，应为 2 条，实际 ${r.total}`);
  assert.equal(r.units.length, r.total, 'limit 足够大时 units.length 应等于 total');
  assert.equal(r.unrelated, false);

  const relS2 = `sessions/${SLUG}/${S2}/session.v4.jsonl.zstd`;
  const relS3 = `sessions/${SLUG}/${S3}/session.v4.jsonl.zstd`;
  const u2 = r.units.find((u) => u.path === relS2);
  const u3 = r.units.find((u) => u.path === relS3);
  assert.ok(u2, `缺少本机已改的会话：${relS2}`);
  assert.ok(u3, `缺少远端已改的会话：${relS3}`);

  assert.equal(u2.state, 'A2');
  assert.equal(u2.stateLabel, '仅本机已修改');
  assert.equal(u2.needsDecision, false, 'A2 不需要裁决');
  assert.equal(u2.muted, false);
  assert.equal(u2.pending, false);
  assert.equal(u2.kind, 'session-log');
  assert.equal(u2.sessionId, S2);
  assert.equal(u2.title, '会话二');

  assert.equal(u3.state, 'A3');
  assert.equal(u3.stateLabel, '仅远端已修改');
  assert.equal(u3.needsDecision, false, 'A3 不需要裁决');
  assert.equal(u3.kind, 'session-log');
  assert.equal(u3.sessionId, S3);
  assert.equal(u3.title, '会话三');

  // 排序：A2(权重2) 与 A3(权重3) —— A2 必须排在前面
  assert.equal(r.units[0].path, relS2, '排序应按 STATE_RANK（越需要关注越靠前）');
});

/* ================= 2. unitStates：远端还没有分支 ================= */

await step('unitStates：远端还没有分支时返回 reason=no-remote，且 units 仍是空数组', async () => {
  const home2 = path.join(tmpRoot, 'home-no-remote');
  mkdirp(home2);
  git(home2, ['init', '-b', 'main']);
  fsNative.writeFileSync(path.join(home2, 'a.txt'), 'x');
  git(home2, ['add', '-A']);
  git(home2, ['commit', '-m', '只有一个本机提交']);

  const e2 = makeEnv(home2);
  const r = await e2.status.unitStates();
  assert.equal(r.reason, 'no-remote');
  assert.equal(r.ok, false);
  assert.equal(Array.isArray(r.units), true);
  assert.deepEqual(r.units, []);
  assert.equal(r.total, 0);
});

/* ================= 3. status()：字段名与类型 ================= */

await step('status()：关键字段存在、类型正确，会话的 same/differs 判定正确', async () => {
  const s = await env.status.status();

  const required = [
    'home', 'configPath', 'remote', 'branch', 'proxy', 'autoRepo', 'repoName', 'workspaceBase',
    'showSidebarButton', 'gitMissing', 'ghAvailable', 'running', 'lastRun', 'current',
    'pending', 'repo', 'sessions', 'workspaces', 'localSessionCount', 'remoteSessionCount',
  ];
  for (const k of required) assert.ok(k in s, `status() 缺少字段 ${k}`);

  assert.equal(s.home, HOME);
  assert.equal(s.configPath, path.join(HOME, 'chat-sync.json'));
  assert.equal(s.branch, 'main');
  assert.equal(typeof s.remote, 'string');
  assert.equal(typeof s.autoRepo, 'boolean');
  assert.equal(typeof s.showSidebarButton, 'boolean');
  assert.equal(typeof s.gitMissing, 'boolean');
  assert.equal(typeof s.ghAvailable, 'boolean');
  assert.equal(s.running, false);
  assert.equal(s.lastRun, null);
  assert.equal(s.current, null);
  assert.equal(Array.isArray(s.pending), true);

  assert.equal(typeof s.repo, 'object');
  assert.equal(s.repo.exists, true);
  assert.equal(typeof s.repo.head, 'string');
  assert.ok(s.repo.head.length > 0, 'repo.head 应非空');
  assert.equal(typeof s.repo.remoteHead, 'string');
  assert.ok(s.repo.remoteHead.length > 0, 'repo.remoteHead 应非空');
  assert.equal(typeof s.repo.dirty, 'number');
  assert.equal(s.repo.dirty, 0, '夹具工作树是干净的');
  assert.equal(typeof s.repo.ahead, 'number');
  assert.equal(typeof s.repo.behind, 'number');
  assert.equal(s.repo.ahead, 1, '本机领先远端 1 个提交（A2 那次）');
  assert.equal(s.repo.behind, 1, '远端比本机多 1 个提交（A3 那次）');

  assert.equal(s.localSessionCount, 3);
  assert.equal(s.remoteSessionCount, 3, '远端 main 上有 3 份会话日志');
  assert.equal(Array.isArray(s.sessions), true);
  assert.equal(s.sessions.length, 3);
  for (const sess of s.sessions) {
    assert.ok(['same', 'differs', 'remote-only', 'local-only'].includes(sess.state), `未知 state ${sess.state}`);
    assert.equal(typeof sess.relLog, 'string');
    assert.equal(typeof sess.size, 'number');
    assert.equal(typeof sess.mtime, 'number');
  }
  const byId = new Map(s.sessions.map((x) => [x.id, x]));
  assert.equal(byId.get(S1).state, 'same', '谁都没改的会话应是 same');
  assert.equal(byId.get(S2).state, 'differs', '仅本机改 → 内容 sha 不同');
  assert.equal(byId.get(S3).state, 'differs', '仅远端改 → 内容 sha 不同');

  assert.equal(Array.isArray(s.workspaces), true);
  assert.equal(s.workspaces.length, 1);
  const w = s.workspaces[0];
  assert.equal(w.id, 'wsA');
  assert.equal(w.title, '项目 A');
  assert.equal(w.recordedPath, '/home/alice/proj');
  assert.equal(typeof w.path, 'string');
  assert.ok(['override', 'base', 'recorded', 'remapped', 'none'].includes(w.pathSource), `未知 pathSource ${w.pathSource}`);
  assert.equal(typeof w.exists, 'boolean');
  assert.equal(w.sessionCount, 3);
});

/* ================= 4–6. 修复：预览 / 截断 / 首个事件就坏 ================= */

const HOME_R = path.join(tmpRoot, 'home-repair');
mkdirp(HOME_R);
git(HOME_R, ['init', '-b', 'main']);
const envR = makeEnv(HOME_R);

const BAD_ID = 'session-bad00000-0000-4000-8000-000000000009';
const BAD_REL = `sessions/${SLUG}/${BAD_ID}/session.v4.jsonl.zstd`;
const BAD_ABS = path.join(HOME_R, BAD_REL);

/** 合法前缀 seq 0..4，然后回退到 2 —— 与真实事故同形（0..2791 后面接 1789） */
function writeBadLog() {
  mkdirp(path.dirname(BAD_ABS));
  fsNative.writeFileSync(BAD_ABS, logBuffer(BAD_ID, CWD_A, [
    event(0), event(1), event(2), event(3), event(4), event(2), event(3),
  ]));
}
writeBadLog();

await step('preview：合法日志 alreadyValid；坏日志给出正确的 keepRows/dropRows/firstProblem；且不改文件', async () => {
  // 合法日志
  const goodRel = `sessions/${SLUG}/${S1}/session.v4.jsonl.zstd`;
  const goodAbs = path.join(HOME_R, goodRel);
  mkdirp(path.dirname(goodAbs));
  fsNative.writeFileSync(goodAbs, logBuffer(S1, CWD_A, [event(0), event(1)]));
  const pg = await envR.repair.preview(goodRel);
  assert.equal(pg.ok, true, JSON.stringify(pg.error));
  assert.equal(pg.alreadyValid, true);
  assert.equal(pg.rel, goodRel);
  assert.equal(pg.totalRows, 3, '表头 + 2 行');

  // 坏日志：预览只看不改
  const before = fsNative.readFileSync(BAD_ABS);
  const pv = await envR.repair.preview(BAD_REL);
  assert.equal(pv.ok, true, JSON.stringify(pv.error));
  assert.equal(pv.alreadyValid, undefined);
  assert.equal(pv.rel, BAD_REL);
  assert.equal(pv.totalRows, 8, '表头 + 7 行');
  assert.equal(pv.keepRows, 6, '保留表头 + seq 0..4');
  assert.equal(pv.dropRows, 2);
  assert.equal(pv.firstProblem.reason, 'rewind');
  assert.equal(pv.firstProblem.line, 7);
  assert.equal(pv.firstProblem.expected, 5);
  assert.equal(pv.firstProblem.got, 2);
  assert.equal(pv.problemCount, 1);
  assert.ok(Array.isArray(pv.droppedTypes));
  assert.equal(pv.bytes, before.length);
  assert.equal(fsNative.readFileSync(BAD_ABS).equals(before), true, '预览绝不能改动文件');

  // 非会话路径 / 不存在的文件：明确报错
  const notLog = await envR.repair.preview('storages/workspace.json');
  assert.equal(notLog.ok, false);
  assert.equal(notLog.error, '这不是会话日志的路径。');
  const missing = await envR.repair.preview(`sessions/${SLUG}/session-nope/session.v4.jsonl.zstd`);
  assert.equal(missing.ok, false);
  assert.equal(missing.error, '本机没有这个文件。');
});

await step('repair：截断后校验通过、原件逐字节备份、保留行的 seq 与原文完全一致', async () => {
  const original = fsNative.readFileSync(BAD_ABS);
  const r = await envR.repair.repair(BAD_REL);

  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.rel, BAD_REL);
  assert.equal(r.keptRows, 6);
  assert.equal(r.droppedRows, 2);
  assert.equal(r.rowCount, 6);

  const after = inspectSessionLog(fsNative.readFileSync(BAD_ABS), zstd);
  assert.equal(after.ok, true, `修复后必须通过校验：${JSON.stringify(after.problems)}`);
  assert.equal(after.rowCount, 6);
  // 保留的每一行 seq 都必须是原来的值 —— 修复不许重编号
  assert.deepEqual(
    after.decoded.parsed.slice(1).map((x) => x.seq),
    [0, 1, 2, 3, 4],
    'seq 必须原样保留，不得重新编号',
  );

  // 原件逐字节备份，且落在本机专属目录里（不参与同步）
  assert.equal(typeof r.backup, 'string');
  assert.ok(fsNative.existsSync(r.backup), `备份文件应当存在：${r.backup}`);
  assert.equal(fsNative.readFileSync(r.backup).equals(original), true, '备份必须与原文件逐字节一致');
  assert.ok(r.backup.includes(path.join('.chat-sync', 'session-backup')), '备份应在 .chat-sync/session-backup 下');

  // 修复后已合法 → 预览与再次修复都不再当作需要修复
  const pv2 = await envR.repair.preview(BAD_REL);
  assert.equal(pv2.alreadyValid, true);
  const r2 = await envR.repair.repair(BAD_REL);
  assert.equal(r2.ok, true);
  assert.equal(r2.alreadyValid, true);
  assert.equal(r2.backup, undefined, '本来就合法时不该再写一份备份');
});

await step('repair：首个事件就损坏时返回 ok:false，且磁盘文件一个字节都不动', async () => {
  const id = 'session-badfirst-0000-4000-8000-000000000010';
  const rel = `sessions/${SLUG}/${id}/session.v4.jsonl.zstd`;
  const abs = path.join(HOME_R, rel);
  mkdirp(path.dirname(abs));
  // 表头之后第一行 seq=5（期望 0）→ 第一处问题在第 2 行
  fsNative.writeFileSync(abs, logBuffer(id, CWD_A, [event(5)]));
  const before = fsNative.readFileSync(abs);

  const pv = await envR.repair.preview(rel);
  assert.equal(pv.ok, true, JSON.stringify(pv.error));
  assert.equal(pv.firstProblem.line, 2, '第一处问题必须落在第 2 行（首个事件）');
  assert.equal(pv.keepRows, 1, '只能保留表头');

  const r = await envR.repair.repair(rel);
  assert.equal(r.ok, false, '首个事件就损坏时截断救不回来，必须明确失败');
  assert.match(String(r.error), /首个事件就损坏/, `错误文案应说明原因，实际：${r.error}`);
  assert.ok(!r.backup, '失败时不该留下备份');
  assert.equal(fsNative.readFileSync(abs).equals(before), true, '失败时磁盘文件必须一个字节都不动');
});

/* ================= 7. 中断恢复 ================= */

const HOME_M = path.join(tmpRoot, 'home-merge');
mkdirp(HOME_M);
git(HOME_M, ['init', '-b', 'main']);
git(HOME_M, ['config', 'user.name', 'test']);
git(HOME_M, ['config', 'user.email', 'test@localhost']);

fsNative.writeFileSync(path.join(HOME_M, 'conflict.txt'), 'base\n');
git(HOME_M, ['add', '-A']);
git(HOME_M, ['commit', '-m', 'base']);

/** 造一个"合并停在半路"的仓库：main 与 other 改同一行 → 冲突 → 不 abort */
function startConflictingMerge(tag) {
  git(HOME_M, ['checkout', '-q', '-B', 'other']);
  fsNative.writeFileSync(path.join(HOME_M, 'conflict.txt'), `other-${tag}\n`);
  git(HOME_M, ['commit', '-aqm', `other side ${tag}`]);

  git(HOME_M, ['checkout', '-q', 'main']);
  fsNative.writeFileSync(path.join(HOME_M, 'conflict.txt'), `main-${tag}\n`);
  git(HOME_M, ['commit', '-aqm', `main side ${tag}`]);

  const merged = git(HOME_M, ['merge', '--no-edit', 'other'], { allowFail: true });
  assert.equal(merged, null, '前置条件：合并必须真的冲突（git merge 应当失败）');
  assert.ok(fsNative.existsSync(path.join(HOME_M, '.git', 'MERGE_HEAD')), '前置条件：MERGE_HEAD 必须存在');
}

await step('recoverInterruptedMerge：恢复后 MERGE_HEAD 消失、工作树干净；且中断期间的会话日志不丢', async () => {
  const envM = makeEnv(HOME_M);
  const reporter = createReporterPort();

  // —— 7a：纯粹的"停在合并中" ——
  startConflictingMerge('1');
  const r = await envM.repair.recoverInterruptedMerge(reporter.createLog());
  assert.equal(r.recovered, true, `恢复应当成功：${r.error || ''}`);
  assert.equal(fsNative.existsSync(path.join(HOME_M, '.git', 'MERGE_HEAD')), false, '恢复后 MERGE_HEAD 必须消失');
  assert.equal(git(HOME_M, ['status', '--porcelain']).trim(), '', '恢复后工作树必须干净');

  // —— 7b：中断期间 DSH 又往会话日志追加了内容 → 恢复不能丢 ——
  const rel = writeSession(HOME_M, 'session-merge00-0000-4000-8000-000000000011', CWD_A, [event(0)], '中断会话');
  git(HOME_M, ['add', '-A']);
  git(HOME_M, ['commit', '-m', '记录会话日志']);

  startConflictingMerge('2');
  // 合并停在半路时，会话日志被追加了 seq 1
  fsNative.writeFileSync(path.join(HOME_M, rel), logBuffer('session-merge00-0000-4000-8000-000000000011', CWD_A, [event(0), event(1)]));
  const grew = fsNative.readFileSync(path.join(HOME_M, rel));

  const log = reporter.createLog();
  const r2 = await envM.repair.recoverInterruptedMerge(log);
  assert.equal(r2.recovered, true, `恢复应当成功：${r2.error || ''}`);
  assert.equal(fsNative.existsSync(path.join(HOME_M, '.git', 'MERGE_HEAD')), false, '恢复后 MERGE_HEAD 必须消失');

  const after = inspectSessionLog(fsNative.readFileSync(path.join(HOME_M, rel)), zstd);
  assert.equal(after.ok, true, '恢复后的会话日志必须仍然合法');
  assert.deepEqual(after.decoded.parsed.slice(1).map((x) => x.seq), [0, 1],
    '中断期间追加的 seq 1 不能丢，且不得重编号');
  assert.equal(fsNative.readFileSync(path.join(HOME_M, rel)).length, grew.length);
});

finish();
