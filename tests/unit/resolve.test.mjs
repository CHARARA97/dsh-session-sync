/**
 * resolve.js 的集成单测：冲突暂存与裁决。
 *
 * 用**真实临时目录 + 真实 git**（裸仓库当远端），装配真实的适配器与
 * `createDeliverer` —— 裁决的语义是"把选择写进计划的输入、重跑同一个计划"，
 * 所以只有跑通「暂存 → 裁决 → 真的改到远端」才算验证过。
 *
 * 运行：node tests/unit/resolve.test.mjs
 * 只碰自己创建的临时目录；git 身份一律用仓库本地配置，不读 ~/.gitconfig。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

import { step, finish } from '../helpers/harness.mjs';

import { createGitPort, ok } from '../../src/adapters/git-cli/index.js';
import { createFsPort } from '../../src/adapters/fs-node/index.js';
import { createZstdPort } from '../../src/adapters/zstd-node/index.js';
import { createReporterPort } from '../../src/adapters/reporter/index.js';
import { createStoresPort } from '../../src/adapters/stores-file/index.js';
import { createHostPort } from '../../src/adapters/host-dsh/index.js';
import { createDeliverer } from '../../src/app/delivery/deliver.js';
import { createRepoSetup } from '../../src/app/repo-setup.js';
import { createResolver } from '../../src/app/conflicts/index.js';
import { createWorkspaceSync } from '../../src/app/workspaces/index.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-resolve-'));

/** 本机 git 全局配置一律不看：协议放行 + 身份由仓库自己配。 */
const fakeGlobal = path.join(tmpRoot, 'gitconfig');
fs.writeFileSync(fakeGlobal, '[protocol "file"]\n\tallow = always\n');
process.env.GIT_CONFIG_GLOBAL = fakeGlobal;

function cleanup() {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
}
process.on('exit', cleanup);

/* ================= 装配 ================= */

/** 把各端口与 app 用例接起来（composition 还没落地，测试里手工装配）。 */
function wire(homeDir) {
  fs.mkdirSync(homeDir, { recursive: true });
  const fsPort = createFsPort();
  const zstd = createZstdPort();
  const git = createGitPort({ home: homeDir, getConfig: () => ({}) });
  const stores = createStoresPort({ home: homeDir, fs: fsPort });
  const host = createHostPort({ home: homeDir, fs: fsPort, zstd });
  const reporter = createReporterPort();
  const deliverer = createDeliverer({ git, fs: fsPort, stores, home: homeDir, zstd });
  const repoSetup = createRepoSetup({ git, fs: fsPort, stores, home: homeDir });
  // 工作区用例与裁决用例互相需要（工作区用例在推送侧登记冲突、裁决用例在
  // 工作区侧执行选择）—— 与 composition 同样用一个延迟解析的引用打破这个环。
  const refs = {};
  const workspaces = createWorkspaceSync({
    git, fs: fsPort, stores, host, home: homeDir, userHome: homeDir, zstd, deliverer,
    recordConflict: (store, rec) => refs.resolver.recordConflict(store, rec),
  });
  const resolver = createResolver({
    git, fs: fsPort, stores, host, home: homeDir, userHome: homeDir, zstd, deliverer, repoSetup,
    cfgProvider: () => stores.loadConfig(), reporter,
    // 工作区侧的裁决现在已经接线：按 ws:<id> 分组、解析真实路径、ensureMirror 后落地
    workspaceSync: () => workspaces,
  });
  refs.resolver = resolver;
  return {
    home: homeDir, fs: fsPort, zstd, git, stores, host, reporter, deliverer, workspaces, resolver,
    log: reporter.createLog(),
  };
}

async function identity(git) {
  await git.run(['config', 'user.name', 'resolve-test']);
  await git.run(['config', 'user.email', 'resolve-test@localhost']);
}

/**
 * 用生产同一条 `ensureRepo` 准备主仓库：init / remote / refspec / 身份 /
 * `.gitignore`（含 `.chat-sync/`）——夹具不自己拼一套，否则会漏掉真实行为
 * （例如 `.chat-sync/` 没有被忽略时，待裁决目录会被 `git add -A` 提交进去）。
 */
async function initRepo(w, originDir) {
  w.stores.writeConfig({ remote: originDir });
  const setup = createRepoSetup({ git: w.git, fs: w.fs, stores: w.stores, home: w.home });
  const r = await setup.ensureRepo(w.stores.loadConfig());
  assert.equal(r.ok, true, r.error);
  await identity(w.git);
}

async function commit(git, msg) {
  assert.equal(ok(await git.run(['add', '-A'])), true, 'git add 失败');
  assert.equal(ok(await git.run(['commit', '-q', '-m', msg])), true, `git commit 失败：${msg}`);
}

/* ================= 夹具 ================= */

let F2 = null;
let F3 = null;
let F4 = null;

/** F4 用的工作区 id（影子仓库分支 `ws/<id>` 由它推导） */
const WS_ID = 'ws-aaaa-1111-2222-333333333333';

/**
 * F2：能跑 `forceUnit` 与「取回侧真冲突」的仓库。
 *   - notes/pull.txt     远端已改成 v2-remote，本机仍是 v1（干净的"仅远端改"）
 *   - notes/conflict.txt 两边各自改了同一行（真冲突）
 */
async function fixtureF2() {
  if (F2) return F2;
  const originDir = path.join(tmpRoot, 'f2-origin.git');
  const homeDir = path.join(tmpRoot, 'f2-home');
  const otherDir = path.join(tmpRoot, 'f2-other');

  const rootGit = createGitPort({ home: tmpRoot, getConfig: () => ({}) });
  assert.equal(ok(await rootGit.run(['init', '--bare', '-b', 'main', originDir])), true, 'init --bare 失败');

  const w = wire(homeDir);
  await initRepo(w, originDir);
  fs.mkdirSync(path.join(homeDir, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(homeDir, 'notes', 'pull.txt'), 'v1\n');
  fs.writeFileSync(path.join(homeDir, 'notes', 'conflict.txt'), 'base\n');
  await commit(w.git, 'base');
  assert.equal(ok(await w.git.run(['push', '-q', '-u', 'origin', 'main'])), true, 'push -u 失败');

  // 另一台机器改两个文件并推上来
  assert.equal(ok(await rootGit.run(['clone', '-q', originDir, otherDir])), true, 'clone 失败');
  const other = createGitPort({ home: otherDir, getConfig: () => ({}) });
  await identity(other);
  fs.writeFileSync(path.join(otherDir, 'notes', 'pull.txt'), 'v2-remote\n');
  fs.writeFileSync(path.join(otherDir, 'notes', 'conflict.txt'), 'remote\n');
  await commit(other, 'remote changes');
  assert.equal(ok(await other.run(['push', '-q', 'origin', 'main'])), true, '远端 push 失败');

  // 本机：拉新引用，然后自己也改冲突文件并提交（制造真冲突）
  assert.equal(ok(await w.git.run(['fetch', '-q', 'origin'])), true, 'fetch 失败');
  fs.writeFileSync(path.join(homeDir, 'notes', 'conflict.txt'), 'local\n');
  await commit(w.git, 'local change');

  F2 = { ...w, originDir, homeDir, otherDir };
  return F2;
}

/**
 * F3：两个"本机已删除、远端未改"的 A9 单元。
 *   - notes/gone.txt   裁决 keep  → 远端保留、本机也不动
 *   - notes/gone2.txt  裁决 delete → 远端真的要删除它
 */
async function fixtureF3() {
  if (F3) return F3;
  const originDir = path.join(tmpRoot, 'f3-origin.git');
  const homeDir = path.join(tmpRoot, 'f3-home');

  const rootGit = createGitPort({ home: tmpRoot, getConfig: () => ({}) });
  assert.equal(ok(await rootGit.run(['init', '--bare', '-b', 'main', originDir])), true, 'init --bare 失败');

  const w = wire(homeDir);
  await initRepo(w, originDir);
  fs.mkdirSync(path.join(homeDir, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(homeDir, 'notes', 'gone.txt'), 'keep\n');
  fs.writeFileSync(path.join(homeDir, 'notes', 'gone2.txt'), 'keep2\n');
  await commit(w.git, 'base');
  assert.equal(ok(await w.git.run(['push', '-q', '-u', 'origin', 'main'])), true, 'push -u 失败');

  // 本机删掉两个文件并提交 → 相对远端是 A9（本机删除、远端未改）
  fs.rmSync(path.join(homeDir, 'notes', 'gone.txt'));
  fs.rmSync(path.join(homeDir, 'notes', 'gone2.txt'));
  await commit(w.git, 'local delete');
  assert.equal(ok(await w.git.run(['fetch', '-q', 'origin'])), true, 'fetch 失败');

  F3 = { ...w, originDir, homeDir, rootGit };
  return F3;
}

/**
 * F4：**登记表里有这个工作区、影子仓库也建得起来** —— 用来验证「工作区侧的裁决
 * 真的在影子仓库里落地」。旧实现在这里只报一句「尚未接线」就把它留在待裁决里。
 *
 *   - 影子仓库分支 `ws/<id>`：先有 base，远端把它改成 remote-ws，本机与此同时改成
 *     local-ws → 一次真正的取回侧 text-overlap 冲突；
 *   - 裁决 `remote` 后本机项目文件必须变成远端那一版，且该项从待裁决里消失。
 */
async function fixtureF4() {
  if (F4) return F4;
  const originDir = path.join(tmpRoot, 'f4-origin.git');
  const homeDir = path.join(tmpRoot, 'f4-home');
  const projDir = path.join(tmpRoot, 'f4-proj');
  const otherDir = path.join(tmpRoot, 'f4-other');

  const rootGit = createGitPort({ home: tmpRoot, getConfig: () => ({}) });
  assert.equal(ok(await rootGit.run(['init', '--bare', '-b', 'main', originDir])), true, 'init --bare 失败');

  const w = wire(homeDir);
  // 登记表里必须有这个工作区，否则会走「已不在登记表中」那条分支
  fs.mkdirSync(path.join(homeDir, 'storages'), { recursive: true });
  fs.writeFileSync(path.join(homeDir, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: [WS_ID], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: {
      workspaces: {
        [WS_ID]: {
          path: projDir,
          title: 'proj',
          sessionIds: [],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      },
    },
  }, null, 2));

  w.stores.writeConfig({ remote: originDir, branch: 'main', workspaceBranchPrefix: 'ws' });
  const setup = createRepoSetup({ git: w.git, fs: w.fs, stores: w.stores, home: homeDir });
  assert.equal((await setup.ensureRepo(w.stores.loadConfig())).ok, true, '主仓库准备失败');
  await identity(w.git);

  // 真实项目目录 + 影子仓库：用生产同一条 ensureMirror，不自己拼一套
  fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(projDir, 'src', 'app.js'), 'base\n');
  const record = w.host.workspaceRecords().find((x) => x.id === WS_ID);
  assert.ok(record, '登记表里应当有这个工作区');
  const mirror = await w.workspaces.ensureMirror(record, projDir, w.stores.loadConfig());
  assert.equal(mirror.ok, true, mirror.error);
  const wsGit = (args, opts) => w.git.inRepo(mirror.gitdir, projDir, args, opts);
  await wsGit(['config', 'user.name', 'resolve-test']);
  await wsGit(['config', 'user.email', 'resolve-test@localhost']);
  assert.equal(ok(await wsGit(['add', '-A'])), true, '影子仓库 add 失败');
  assert.equal(ok(await wsGit(['commit', '-q', '-m', 'base'])), true, '影子仓库 base 提交失败');
  assert.equal(
    ok(await wsGit(['push', '-q', '-u', 'origin', `HEAD:refs/heads/${mirror.branch}`])),
    true, '工作区分支首次上传失败',
  );

  // 另一台机器改同一个文件并推上来
  assert.equal(ok(await rootGit.run(['clone', '-q', originDir, otherDir])), true, 'clone 失败');
  const other = createGitPort({ home: otherDir, getConfig: () => ({}) });
  assert.equal(ok(await other.run(['checkout', '-q', mirror.branch])), true, '切换到工作区分支失败');
  await identity(other);
  fs.writeFileSync(path.join(otherDir, 'src', 'app.js'), 'remote-ws\n');
  await commit(other, 'remote changes ws');
  assert.equal(ok(await other.run(['push', '-q', 'origin', `HEAD:refs/heads/${mirror.branch}`])), true, '远端 push 失败');

  // 本机影子仓库：先拉新引用，自己也改同一行并提交 → 两边分叉
  assert.equal(ok(await wsGit(['fetch', '-q', 'origin'])), true, 'fetch 失败');
  fs.writeFileSync(path.join(projDir, 'src', 'app.js'), 'local-ws\n');
  assert.equal(ok(await wsGit(['add', '-A'])), true);
  assert.equal(ok(await wsGit(['commit', '-q', '-m', 'local change ws'])), true);

  F4 = { ...w, originDir, homeDir, projDir, otherDir, mirror, wsGit };
  return F4;
}

/** 交付侧计划用的 ctx（与 deliver.js 顶部注释一致） */
function deliveryCtx(w, extra = {}) {
  return {
    repo: 'main',
    git: (args, opts) => w.git.run(args, opts),
    ref: 'refs/remotes/origin/main',
    branch: 'main',
    kindLabel: '主数据',
    label: '主数据',
    decisions: new Map(),
    forced: new Map(),
    ignore: () => false,
    worktree: w.home,
    commitMessage: 'dsh-chat-sync',
    ...extra,
  };
}

/* ================= 1. 暂存：去重 / 落盘 / 空目录 ================= */

await step('recordConflict：同一个 repo:path 只登记一次（去重），第二次不覆盖留档', async () => {
  const w = wire(path.join(tmpRoot, 'f1-home'));
  const store = w.stores.createPending();

  const first = await w.resolver.recordConflict(store, {
    repo: 'main', side: 'pull', relPath: 'notes/a.txt', kind: 'file',
    reason: 'text-overlap', theirsRef: Buffer.from('remote-a\n'),
  });
  const second = await w.resolver.recordConflict(store, {
    repo: 'main', side: 'pull', relPath: 'notes/a.txt', kind: 'file',
    reason: 'text-overlap', theirsRef: Buffer.from('remote-a-changed\n'),
  });

  assert.equal(store.conflicts.length, 1, '同一路径被登记了两次');
  assert.equal(first, second, '去重应返回已存在的那一条');
  assert.equal(first.id, 'main:notes/a.txt');
  assert.deepEqual(
    w.fs.read(path.join(store.dir, 'files', '1-theirs')),
    Buffer.from('remote-a\n'),
    '第一次的留档被第二次覆盖了',
  );
  assert.deepEqual(w.fs.readdir(path.join(store.dir, 'files')), ['1-theirs']);
});

await step('recordConflict：远端版本单独落盘，theirsCopy 是相对 store.dir 的 posix 路径；远端删除则不留档', async () => {
  const w = wire(path.join(tmpRoot, 'f1b-home'));
  const store = w.stores.createPending();

  const inline = await w.resolver.recordConflict(store, {
    repo: 'main', relPath: 'notes/b.txt', kind: 'file', reason: 'text-overlap',
    theirsRef: Buffer.from('remote-b\n'),
  });
  assert.equal(inline.theirsCopy, 'files/1-theirs');
  assert.equal(inline.theirsRef, '(inline)');
  assert.equal(inline.theirsDeleted, false);
  assert.equal(inline.path, 'notes/b.txt');
  assert.equal(inline.side, 'pull', '缺省 side 应为 pull');
  assert.ok(!inline.theirsCopy.includes('\\'), 'theirsCopy 必须是 posix 路径');
  assert.deepEqual(w.fs.read(path.join(store.dir, inline.theirsCopy)), Buffer.from('remote-b\n'));

  // 本机文件一个字节都没动（暂存阶段不碰工作树）
  assert.equal(w.fs.exists(path.join(w.home, 'notes/b.txt')), false);

  const deleted = await w.resolver.recordConflict(store, {
    repo: 'main', relPath: 'notes/removed.txt', kind: 'file', reason: 'remote-deleted', theirsRef: null,
  });
  assert.equal(deleted.theirsDeleted, true);
  assert.equal(deleted.theirsCopy, null);
  assert.equal(deleted.theirsRef, null);

  // 通过 { sha } 从对象库取（二进制安全）——用真实仓库验一次
  const g = await fixtureF3();
  const shaRes = await g.git.run(['rev-parse', 'origin/main:notes/gone.txt']);
  assert.equal(ok(shaRes), true);
  const bySha = await g.resolver.recordConflict(g.stores.createPending(), {
    repo: 'main', relPath: 'notes/by-sha.txt', kind: 'file', reason: 'text-overlap',
    theirsRef: { sha: String(shaRes.out).trim() },
  });
  assert.equal(bySha.theirsRef, String(shaRes.out).trim());
  assert.ok(bySha.theirsCopy, '{ sha } 形态没有留档');
});

await step('没有冲突时 createPending + savePending 不在磁盘留下任何目录', () => {
  const homeDir = path.join(tmpRoot, 'empty-home');
  const fsPort = createFsPort();
  fs.mkdirSync(homeDir, { recursive: true });
  const stores = createStoresPort({ home: homeDir, fs: fsPort });

  const store = stores.createPending();
  assert.equal(store.conflicts.length, 0);
  assert.equal(stores.savePending(store), null, '没有冲突时 savePending 应返回 null');

  assert.equal(fsPort.exists(store.dir), false, '空 store 在磁盘上留下了目录');
  assert.equal(fsPort.exists(stores.pendingRoot()), false, '空 pending 根目录不该被创建');
  assert.deepEqual(stores.listPending(), []);
  assert.deepEqual(fsPort.readdir(homeDir).filter((n) => n === '.chat-sync'), []);
});

/* ================= 2. forceUnit：用远端覆盖本机 ================= */

await step("forceUnit('pull')：用远端版本覆盖本机单个文件", async () => {
  const w = await fixtureF2();
  const rel = 'notes/pull.txt';
  const abs = path.join(w.home, rel);
  assert.equal(fs.readFileSync(abs, 'utf8'), 'v1\n');

  const r = await w.resolver.forceUnit(rel, 'pull');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.mode, 'pull');
  assert.equal(r.path, rel);
  assert.equal(fs.readFileSync(abs, 'utf8'), 'v2-remote\n', '本机文件没有被远端版本覆盖');

  // 结果被提交成快照，工作树干净（否则下一次合并会被 git 拒绝）
  const st = await w.git.run(['status', '--porcelain']);
  assert.equal(ok(st), true);
  assert.equal(String(st.out).trim(), '', `工作树不干净：${st.out}`);

  // mode 只认 pull / push
  assert.equal((await w.resolver.forceUnit(rel, 'nonsense')).ok, false);
  assert.equal((await w.resolver.forceUnit('', 'pull')).ok, false);
});

/* ================= 3. 取回侧裁决：真冲突物化 ================= */

await step('取回侧裁决：真冲突下 choice=remote 把远端版本物化到本机并收尾合并', async () => {
  const w = await fixtureF2();
  const rel = 'notes/conflict.txt';

  // 造一条取回侧冲突记录（界面里由取回计划登记；这里直接登记同一形状）
  const store = w.stores.createPending();
  const conflict = await w.resolver.recordConflict(store, {
    repo: 'main', side: 'pull', relPath: rel, kind: 'file', reason: 'text-overlap',
    theirsRef: Buffer.from('remote\n'),
  });
  assert.ok(w.stores.savePending(store), 'manifest 没有落盘');

  const r = await w.resolver.resolveConflicts({
    pendingId: store.id,
    decisions: [{ id: conflict.id, choice: 'remote' }],
  });
  assert.equal(r.ok, true, r.error || JSON.stringify(r.detail?.errors));
  assert.equal(r.remaining, 0, '全部裁决完应清空待裁决记录');
  assert.deepEqual(r.detail.errors, []);
  assert.equal(fs.readFileSync(path.join(w.home, rel), 'utf8'), 'remote\n', '本机没有换成远端版本');
  assert.equal(w.stores.listPending().length, 0, '处理完的待裁决记录没有被清掉');

  const st = await w.git.run(['status', '--porcelain']);
  assert.equal(String(st.out).trim(), '', `合并没有收尾干净：${st.out}`);
});

/* ================= 4. delivery 侧：部分裁决 + 删除真的传播 ================= */

await step('部分裁决：只提交已选的那一项，其余留在 pending 里（manifest 仍在磁盘上）', async () => {
  const w = await fixtureF3();
  const ctx = deliveryCtx(w);

  // 两个 A9（本机删除、远端未改）→ 计划里应有两条 holds
  const built = await w.deliverer.build(w.log, ctx);
  assert.equal(built.ok, true, built.error);
  assert.equal(built.plan.holds.length, 2, `holds 数量不对：${JSON.stringify(built.plan.holds.map((h) => h.reason))}`);
  assert.deepEqual(
    built.plan.holds.map((h) => h.unit.path).sort(),
    ['notes/gone.txt', 'notes/gone2.txt'],
  );
  assert.ok(built.plan.holds.every((h) => h.reason === 'delete-local'));

  const store = w.stores.createPending();
  const conflicts = await w.resolver.recordHeldUnits(w.log, store, built.plan, ctx);
  assert.equal(conflicts.length, 2);
  assert.ok(conflicts.every((c) => c.side === 'delivery'), '推送侧登记的 side 应为 delivery');
  assert.ok(conflicts.every((c) => c.kind === 'file' && c.theirsDeleted === false));
  assert.ok(w.stores.savePending(store), 'manifest 没有落盘');

  const byPath = new Map(conflicts.map((c) => [c.path, c]));
  const kept = byPath.get('notes/gone.txt');
  const deleted = byPath.get('notes/gone2.txt');
  assert.ok(kept && deleted);

  // 只裁决其中一项
  const r = await w.resolver.resolveConflicts({
    pendingId: store.id,
    decisions: [{ id: kept.id, choice: 'keep' }],
  });
  assert.equal(r.ok, true, r.error || JSON.stringify(r.detail?.errors));
  assert.equal(r.remaining, 1, '未选的那一项应当留在待裁决里');

  const still = w.stores.listPending();
  assert.equal(still.length, 1, '部分裁决后 manifest 应仍在磁盘上');
  assert.equal(still[0].conflicts.length, 1);
  assert.equal(still[0].conflicts[0].id, deleted.id, '留下的应当是没选的那一项');
  assert.equal(w.fs.exists(path.join(still[0].dir, 'manifest.json')), true);

  F3.keptConflict = kept;
  F3.deletedConflict = deleted;
  F3.pendingId = store.id;
});

await step("删除类裁决：'keep' 也写进 ignore.json.decisions，unitDecision 读得回来", async () => {
  const w = await fixtureF3();
  const kept = w.keptConflict;
  assert.ok(kept, '上一步没有留下 keep 冲突');

  const d = w.resolver.unitDecision(kept.id);
  assert.ok(d, `没有记住 ${kept.id} 的决定`);
  assert.equal(d.choice, 'keep');
  assert.equal(typeof d.at, 'number');
  assert.equal(kept.id, 'main:notes/gone.txt');

  // 记忆是持久化的（写的是 <HOME>/.chat-sync/ignore.json，不是内存）
  const onDisk = JSON.parse(fs.readFileSync(w.stores.ignoreConfigPath(), 'utf8'));
  assert.equal(onDisk.decisions[kept.id].choice, 'keep');

  // 读得回来，也能清掉（取消记忆）
  assert.equal(w.resolver.unitDecision('main:never-seen'), null);
  assert.equal(w.resolver.setUnitDecision('main:tmp.txt', 'delete'), 'delete');
  assert.equal(w.resolver.unitDecision('main:tmp.txt').choice, 'delete');
  assert.equal(w.resolver.setUnitDecision('main:tmp.txt', null), null);
  assert.equal(w.resolver.unitDecision('main:tmp.txt'), null);
});

/**
 * 回归：曾经的真实数据丢失路径。
 *
 * 修复前：推送侧对删除类情形用 `else` 兜底，`modify-delete`（远端删了、本机改了）
 * 收到 `local`（用户本意是"保留本机"）会走成「接受删除」，把本机文件删掉；
 * 而取回侧对同一输入却是"保留本机"。同一个 (情形, 裁决) 两侧行为相反。
 *
 * 现在入口按登记表校验：`local` 对删除类情形非法，整批裁决在执行任何动作之前被拒绝。
 */
await step('边界：删除类情形收到「保留本机」时整批拒绝，且一个文件都不动', async () => {
  const w = await fixtureF3();
  const deleted = w.deletedConflict;
  assert.ok(deleted, '没有可用的 delete 冲突');

  // 先确认本机文件确实处于"已删除"状态（否则这条回归没有意义）
  assert.equal(fs.existsSync(path.join(w.home, 'notes', 'gone2.txt')), false, '夹具不对：本机应当已经删掉它');

  const pendingBefore = JSON.stringify(w.stores.listPending());
  const r = await w.resolver.resolveConflicts({
    pendingId: w.pendingId,
    decisions: [{ id: deleted.id, choice: 'local' }],
  });

  assert.equal(r.ok, false, '非法组合必须被拒绝');
  assert.match(r.error, /CC-10/, '报错必须带稳定代号，便于直达登记表');
  assert.match(r.error, /不支持裁决「local」/, '报错要说清是哪个裁决不支持');
  assert.match(r.error, /可选 delete \/ keep/, '报错要给出可选值');

  // 关键：拒绝发生在任何动作之前 —— 待裁决记录、决策记忆、本机文件都没被动
  assert.equal(JSON.stringify(w.stores.listPending()), pendingBefore, '待裁决记录被改动了');
  assert.equal(w.resolver.unitDecision(deleted.id), null, '不该写入任何裁决记忆');
  assert.equal(fs.existsSync(path.join(w.home, 'notes', 'gone2.txt')), false, '本机文件状态被改动了');
});

await step("delivery 侧完整回路：A9 裁决 'delete' → 远端 main 上那个文件真的被删除", async () => {
  const w = await fixtureF3();
  const deleted = w.deletedConflict;
  assert.ok(deleted, '没有可用的 delete 冲突');
  assert.equal(deleted.id, 'main:notes/gone2.txt');

  // 远端此刻还有这两个文件
  const before = String((await w.rootGit.run(['--git-dir', w.originDir, 'ls-tree', '-r', '--name-only', 'main'])).out);
  assert.ok(before.includes('notes/gone2.txt'), `夹具不对，远端本来就没有它：${before}`);

  const r = await w.resolver.resolveConflicts({
    pendingId: w.pendingId,
    decisions: [{ id: deleted.id, choice: 'delete' }],
  });
  assert.equal(r.ok, true, r.error || JSON.stringify(r.detail?.errors));
  assert.equal(r.remaining, 0);
  assert.deepEqual(r.detail.errors, []);
  assert.equal(w.stores.listPending().length, 0, '处理完的待裁决记录没有被清掉');

  // 「删除」是在推送侧被真正交付的：远端 main 上真的没有了
  const after = String((await w.rootGit.run(['--git-dir', w.originDir, 'ls-tree', '-r', '--name-only', 'main'])).out);
  assert.equal(after.includes('notes/gone2.txt'), false, `远端仍有 notes/gone2.txt：${after}`);
  // 上一轮选 keep 的那一个必须还在远端（删除没有误伤）
  assert.equal(after.includes('notes/gone.txt'), true, `keep 的文件被误删了：${after}`);

  // 决定被记住
  assert.equal(w.resolver.unitDecision(deleted.id).choice, 'delete');

  // 交付提交是双父的：本机 HEAD 成为 main 的祖先（本机不会分叉）
  const anc = await w.git.run(['merge-base', '--is-ancestor', 'HEAD', 'refs/remotes/origin/main']);
  assert.equal(ok(anc), true, '交付后本机 HEAD 不是远端 main 的祖先（分叉了）');
});

/* ================= 5. 工作区侧：接线后真的在影子仓库里落地 ================= */
// 旧实现在这里只报一句「工作区裁决尚未接线」—— 那是在重构中途的临时状态。
// 现在 resolveConflicts 会按 `ws:<id>` 分组、解析真实路径、ensureMirror 之后
// 调用 resolveInRepo，所以这两条断言换成真正有价值的两件事：
//   (a) 工作区不在登记表里 → 明确报错、**不静默丢弃**（该项仍在待裁决记录里）；
//   (b) 工作区在登记表里且影子仓库建得起来 → 裁决真的改到工作区文件、且该项消失。

await step('工作区裁决(a)：工作区不在登记表里时明确报错，且该项仍留在待裁决里（不静默丢弃）', async () => {
  const w = wire(path.join(tmpRoot, 'ws-home'));
  const store = w.stores.createPending();
  const c = await w.resolver.recordConflict(store, {
    repo: 'ws:proj-1', side: 'pull', relPath: 'src/app.js', kind: 'file',
    reason: 'text-overlap', theirsRef: Buffer.from('remote\n'),
    workspaceLabel: 'proj',
  });
  assert.ok(w.stores.savePending(store));

  const r = await w.resolver.resolveConflicts({
    pendingId: store.id,
    decisions: [{ id: c.id, choice: 'local' }],
  });
  assert.equal(r.ok, false, '工作区项没处理，不应返回成功');
  assert.equal(r.remaining, 1, '没处理的工作区项必须留在待裁决里');
  assert.equal(r.detail.errors.length, 1);
  // 必须说清「为什么没处理」，而且带上具体是哪个工作区
  // errors 现在是结构化条目 { code, reason, path, message }，
  // 代号 RE-xx 让"用户报一句界面文字"能直达产生点。
  const issue = r.detail.errors[0];
  assert.equal(typeof issue, 'object', 'errors 应当是结构化条目');
  assert.equal(issue.reason, 'workspace-missing');
  assert.match(issue.code, /^RE-\d{2}$/);
  assert.equal(issue.path, 'ws:proj-1');
  assert.match(issue.message, /工作区已不在登记表中/);
  // 记录仍在磁盘上，界面下次还能看到它 —— 证明不是静默丢弃
  const still = w.stores.listPending();
  assert.equal(still.length, 1);
  assert.equal(still[0].conflicts[0].id, c.id);
  assert.equal(w.fs.exists(path.join(still[0].dir, 'manifest.json')), true, 'manifest 必须留在磁盘上');

  // 未知 pendingId / 没有选择任何一项
  assert.equal((await w.resolver.resolveConflicts({ pendingId: 'nope', decisions: [] })).ok, false);
  const noneChosen = await w.resolver.resolveConflicts({ pendingId: store.id, decisions: [] });
  assert.equal(noneChosen.ok, false);
  assert.equal(noneChosen.outcome, 'needs-choice');
});

await step('工作区裁决(b)：已接线的裁决真的在影子仓库里生效，且该项从待裁决里消失', async () => {
  const w = await fixtureF4();
  const rel = 'src/app.js';
  const abs = path.join(w.projDir, rel);
  assert.equal(fs.readFileSync(abs, 'utf8'), 'local-ws\n', '前置条件：本机是 local-ws');

  // 造一条取回侧冲突记录（真实取回由计划登记；这里登记同一形状）
  const store = w.stores.createPending();
  const c = await w.resolver.recordConflict(store, {
    repo: `ws:${WS_ID}`, side: 'pull', relPath: rel, kind: 'file', reason: 'text-overlap',
    theirsRef: Buffer.from('remote-ws\n'), workspaceLabel: 'proj',
  });
  assert.ok(w.stores.savePending(store));

  const r = await w.resolver.resolveConflicts({
    pendingId: store.id,
    decisions: [{ id: c.id, choice: 'remote' }],
  });
  assert.equal(r.ok, true, r.error || JSON.stringify(r.detail?.errors));
  assert.deepEqual(r.detail.errors, []);
  assert.equal(r.remaining, 0, '全部裁决完应清空待裁决记录');
  // 裁决真的改到了工作区文件（不是只把记录删掉）
  assert.equal(fs.readFileSync(abs, 'utf8'), 'remote-ws\n', '本机工作区文件没有换成远端版本');
  // 影子仓库里也收尾干净：合并已提交、没有残留的未合并项
  const leftU = await w.wsGit(['diff', '--name-only', '--diff-filter=U']);
  assert.equal(ok(leftU) && !String(leftU.out).trim(), true, `影子仓库仍有未合并项：${leftU.out}`);
  const st = await w.wsGit(['status', '--porcelain']);
  assert.equal(String(st.out).trim(), '', `影子仓库工作树不干净：${st.out}`);
  // 记录确实从待裁决里消失
  assert.equal(w.stores.listPending().length, 0, '处理完的待裁决记录没有被清掉');
});

cleanup();
finish();
