/**
 * 工作区同步用例的单测（`src/app/workspaces.js`）。
 *
 * 原则：**真的用临时目录 + 真的 git**（`fs.mkdtempSync`），裸仓库当远端。
 * 测试文件不受 app 层的 `node:` 限制，可以直接用 `node:fs`；但被测代码只能
 * 通过端口碰 IO，所以这里照样装配真实的适配器（fs / git / zstd / stores / host），
 * 这样"端口没接错"本身也被覆盖到。
 *
 * 运行：node tests/unit/workspaces.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

import { step, finish } from '../helpers/harness.mjs';

import { createFsPort } from '../../src/adapters/fs-node/index.js';
import { createGitPort } from '../../src/adapters/git-cli/index.js';
import { createZstdPort } from '../../src/adapters/zstd-node/index.js';
import { createStoresPort } from '../../src/adapters/stores-file/index.js';
import { createHostPort } from '../../src/adapters/host-dsh/index.js';
import { createReporterPort } from '../../src/adapters/reporter/index.js';
import { createDeliverer } from '../../src/app/deliver.js';
import { createWorkspaceSync } from '../../src/app/workspaces.js';
import { matchIgnoreRules } from '../../src/domain/ignore.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-workspaces-'));
process.on('exit', () => {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

const fsPort = createFsPort();
const zstd = createZstdPort();
const reporter = createReporterPort();

/**
 * 装配一台"机器"：DSH HOME + 五个适配器 + 工作区用例。
 * `cfg` 用对象引用共享给 GitPort 的 getConfig，所以测试里可以直接改 cfg.remote。
 */
function makeEnv(name) {
  const base = path.join(tmpRoot, name);
  const home = path.join(base, 'home');
  fs.mkdirSync(home, { recursive: true });

  const cfg = {
    remote: '',
    branch: 'main',
    workspaceBranchPrefix: 'ws',
    commitMessage: 'dsh-chat-sync',
    gitUserName: 'tester',
    gitUserEmail: 'tester@localhost',
    workspaceExtraIgnore: ['node_modules', '.pnpm-store', '.npm-cache', '.venv', 'dist', 'build'],
    extraIgnore: [],
    createWorkspaceIgnoreFile: true,
  };

  const git = createGitPort({ home, getConfig: () => cfg });
  const stores = createStoresPort({ home, fs: fsPort });
  const host = createHostPort({ home, fs: fsPort, zstd });
  const deliverer = createDeliverer({ git, fs: fsPort, stores, home, zstd });

  const conflicts = [];
  const recordConflict = async (store, conflict) => {
    conflicts.push(conflict);
    store.conflicts.push({ id: `${conflict.repo}:${conflict.relPath}`, ...conflict });
    return conflict;
  };

  const sync = createWorkspaceSync({
    git, fs: fsPort, stores, host, home, zstd, deliverer,
    userHome: os.homedir(),
    recordConflict,
  });

  return { base, home, cfg, git, stores, host, deliverer, sync, conflicts };
}

/** 在 cwd 下跑一条 git（测试自己的夹具用；被测代码走端口） */
function gitAt(env, cwd, args) {
  return env.git.run(args, { cwd });
}

/** 建一个工作区目录并返回 { project, ws } */
function makeProject(env, name, wsId = 'wsA') {
  const project = path.join(env.base, name);
  fs.mkdirSync(project, { recursive: true });
  return { project, ws: { id: wsId, title: '项目 ' + wsId, path: project, sessionIds: [] } };
}

/* ================= 1. ensureMirror 写出的 info/exclude ================= */

await step('ensureMirror：目录名带尾斜杠、用户 ! 例外原样透传、忽略文件自身在排除列表里', async () => {
  const env = makeEnv('exclude');
  const { project, ws } = makeProject(env, 'proj');

  // 一个嵌套 git 仓库（会自动进入排除列表）
  await gitAt(env, project, ['init', '-q', '-b', 'main', 'vendor/inner']);
  // 用户自己的忽略规则（含 ! 例外，必须原样透传 —— 加了尾斜杠就变成无效规则）
  fs.writeFileSync(path.join(project, '.dsh-chat-sync-ignore'), '*.log\n!keep.log\n');
  // 配置里的规则（workspaceFiles）也要并进 exclude
  env.stores.writeIgnore({ workspaceFiles: { wsA: ['secret.txt'] } });

  const mirror = await env.sync.ensureMirror(ws, project, env.cfg);
  assert.equal(mirror.ok, true, `ensureMirror 失败：${mirror.error}`);
  assert.deepEqual(mirror.nested, ['vendor/inner'], '应发现嵌套 git 仓库');

  const exclPath = env.sync.nestedIgnorePath(mirror.gitdir);
  assert.equal(exclPath, env.sync.mirrorExcludePath(mirror.gitdir));
  assert.ok(fs.existsSync(exclPath), 'info/exclude 没有被写出');
  const text = fs.readFileSync(exclPath, 'utf8');
  const lines = text.split('\n');

  // 目录：带尾斜杠
  assert.ok(lines.includes('.git/'), '缺少 .git/');
  assert.ok(lines.includes('node_modules/'), '缺少 node_modules/');
  assert.ok(lines.includes('dist/'), '缺少 dist/（来自 workspaceExtraIgnore）');
  assert.ok(lines.includes('vendor/inner/'), '嵌套 git 仓库应带尾斜杠出现');
  // 用户规则（来自 .dsh-chat-sync-ignore）：原样透传，不能带尾斜杠
  assert.ok(lines.includes('*.log'), '用户规则应原样透传（带通配符，不能加尾斜杠）');
  assert.ok(lines.includes('!keep.log'), '! 例外必须原样透传');
  assert.ok(!text.includes('!keep.log/'), '! 例外被错误地加了尾斜杠');
  // 配置里的规则（workspaceFiles）也要并进 exclude
  assert.ok(lines.includes('secret.txt'), '配置里的 workspaceFiles 规则应并入 exclude');
  // 忽略规则文件自身：原样，且不带尾斜杠
  assert.ok(lines.includes('.dsh-chat-sync-ignore'), '忽略文件自身应在排除列表里');
  assert.ok(!text.includes('.dsh-chat-sync-ignore/'), '忽略文件被错误地当成目录');
});

/* ================= 2. findNestedRepos ================= */

await step('findNestedRepos：发现两层深的独立仓库与空仓库，跳过 SKIP 目录', async () => {
  const env = makeEnv('nested');
  const { project } = makeProject(env, 'proj');

  await gitAt(env, project, ['init', '-q', '-b', 'main', 'a/b']);            // 两层深
  await gitAt(env, project, ['init', '-q', '-b', 'main', 'emptyrepo']);      // 空仓库
  await gitAt(env, project, ['init', '-q', '-b', 'main', 'node_modules/dep']); // 应被跳过
  await gitAt(env, project, ['init', '-q', '-b', 'main', 'build/out']);        // 应被跳过
  fs.mkdirSync(path.join(project, 'plain', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(project, 'plain', 'sub', 'x.txt'), 'x');        // 普通目录不算

  const found = env.sync.findNestedRepos(project);
  assert.deepEqual(found, ['a/b', 'emptyrepo'],
    `嵌套仓库识别不对：${JSON.stringify(found)}`);
});

/* ================= 3. discoverGitlinks ================= */

await step('discoverGitlinks：报出索引里 mode=160000 的路径', async () => {
  const env = makeEnv('gitlinks');
  const { project, ws } = makeProject(env, 'proj');

  // 造一个真实的嵌套仓库（有提交，父仓库 add 时才会记成 gitlink）
  const inner = path.join(project, 'vendor', 'other');
  await gitAt(env, project, ['init', '-q', '-b', 'main', 'vendor/other']);
  fs.writeFileSync(path.join(inner, 'x.txt'), 'x');
  assert.equal((await gitAt(env, inner, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'])).code, 0);
  assert.equal((await gitAt(env, inner, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'inner'])).code, 0);
  fs.writeFileSync(path.join(project, 'a.txt'), 'a');

  const mirror = await env.sync.ensureMirror(ws, project, env.cfg);
  assert.equal(mirror.ok, true, `ensureMirror 失败：${mirror.error}`);
  const gitFor = (args, opts) => env.git.inRepo(mirror.gitdir, project, args, opts);

  // ensureMirror 已经把扫描到的嵌套仓库写进 info/exclude，所以普通 `add -A` 根本不会
  // 把它记进索引；discoverGitlinks 兜的是"漏网"的那些（比 maxDepth 更深、
  // 或上次同步就已经在索引里的）。这里用 -f 强制把 gitlink 塞进索引来复现那种情况。
  assert.equal((await gitFor(['add', '-f', '--', 'vendor/other'])).code, 0, 'add -f 失败');
  const lsFiles = await gitFor(['ls-files', '-s']);
  assert.ok(String(lsFiles.out).includes('160000'), `索引里没有 gitlink：${lsFiles.out}`);
  const links = await env.sync.discoverGitlinks(gitFor, project);
  assert.deepEqual(links, ['vendor/other'], `gitlink 识别不对：${JSON.stringify(links)}`);
});

/* ================= 4. ensureIgnoreFile ================= */

await step('ensureIgnoreFile：新建写模板 / 已存在不覆盖 / 开关为 false 返回 null', () => {
  const env = makeEnv('ignorefile');
  const { project } = makeProject(env, 'proj');

  const p = env.sync.ignoreFilePath(project);
  assert.equal(env.sync.ensureIgnoreFile(project, env.cfg), p, '应创建并返回路径');
  assert.ok(fs.existsSync(p), '忽略文件没有被创建');
  const created = fs.readFileSync(p, 'utf8');
  assert.ok(created.includes('本文件不参与同步'), '新建内容应来自 WORKSPACE_IGNORE_TEMPLATE');

  // 已存在：一个字节都不能动
  fs.writeFileSync(p, '# 我的规则\n*.tmp\n');
  assert.equal(env.sync.ensureIgnoreFile(project, env.cfg), p);
  assert.equal(fs.readFileSync(p, 'utf8'), '# 我的规则\n*.tmp\n', '已存在的忽略文件被覆盖了');

  // 关掉自动创建
  const sub = path.join(project, 'sub');
  fs.mkdirSync(sub);
  assert.equal(env.sync.ensureIgnoreFile(sub, { createWorkspaceIgnoreFile: false }), null);
  assert.equal(fs.existsSync(env.sync.ignoreFilePath(sub)), false, '关掉之后不该创建文件');
});

/* ================= 5. ignoreRules ================= */

await step('ignoreRules：配置规则在前、忽略文件在后（! 可覆盖）；read/write 往返一致', () => {
  const env = makeEnv('rules');
  const { project } = makeProject(env, 'proj', 'wsR');

  env.stores.writeIgnore({ workspaceFiles: { wsR: ['*.log', 'secret/'] } });
  fs.writeFileSync(env.sync.ignoreFilePath(project), '*.tmp\n!keep.log\n');

  const rules = env.sync.ignoreRules('wsR', project);
  assert.deepEqual(rules, ['*.log', 'secret/', '*.tmp', '!keep.log'],
    `规则顺序不对：${JSON.stringify(rules)}`);

  // 顺序真的产生语义：文件里的 ! 覆盖了配置里的 *.log
  assert.equal(matchIgnoreRules('keep.log', rules), false, '!keep.log 应取消忽略');
  assert.equal(matchIgnoreRules('other.log', rules), true, '*.log 仍应命中');
  assert.equal(matchIgnoreRules('a.tmp', rules), true, '文件规则应生效');

  // read/write 往返
  assert.equal(env.sync.readIgnoreFile(project), '*.tmp\n!keep.log\n');
  env.sync.writeIgnoreFile(project, '!keep.log\n');
  assert.equal(env.sync.readIgnoreFile(project), '!keep.log\n');
  assert.equal(env.sync.readIgnoreFile(path.join(project, 'nope')), '', '不存在时返回空串');
});

/* ================= 6. 端到端：push / pull 一个工作区 ================= */

await step('端到端：pushWorkspace 推到 ws/<id>（嵌套仓库不在其中），远端改一次 pullWorkspace 拿得回来', async () => {
  const env = makeEnv('e2e');
  const { project, ws } = makeProject(env, 'proj');

  // 项目文件
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'README.md'), 'hello\n');
  fs.writeFileSync(path.join(project, 'src', 'a.txt'), 'a\n');

  // 嵌套独立仓库：内容不应进入远端
  const inner = path.join(project, 'vendor', 'inner');
  await gitAt(env, project, ['init', '-q', '-b', 'main', 'vendor/inner']);
  fs.writeFileSync(path.join(inner, 'secret.txt'), 'inner\n');
  assert.equal((await gitAt(env, inner, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'])).code, 0);
  assert.equal((await gitAt(env, inner, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'inner'])).code, 0);

  // 裸仓库当远端
  const remoteDir = path.join(env.base, 'remote.git');
  assert.equal((await gitAt(env, env.home, ['init', '--bare', '-q', '-b', 'main', remoteDir])).code, 0);
  env.cfg.remote = remoteDir;

  const progress = reporter.createLog();
  const store = env.stores.createPending();
  const result = { direction: 'push', commits: [], workspaces: [] };
  const pushed = await env.sync.pushWorkspace(progress, env.cfg, ws, result, store);

  assert.equal(pushed.error, undefined, `推送失败：${pushed.error}`);
  assert.equal(pushed.pushed, true, '首次推送应成功');
  assert.equal(pushed.nested, 1, '应报告 1 个嵌套仓库');
  assert.equal(result.commits.length, 1, '工作区应产生一个本地快照提交');

  // 远端 ws/<id> 分支上的内容
  const ls = await gitAt(env, env.home, ['--git-dir', remoteDir, 'ls-tree', '-r', '--name-only', `ws/${ws.id}`]);
  assert.equal(ls.code, 0, `读取远端分支失败：${ls.err}`);
  const names = String(ls.out).split('\n').map((s) => s.trim()).filter(Boolean);
  assert.ok(names.includes('README.md'), `远端缺少 README.md：${names.join(', ')}`);
  assert.ok(names.includes('src/a.txt'), `远端缺少 src/a.txt：${names.join(', ')}`);
  assert.ok(!names.some((n) => n.startsWith('vendor/inner')), `嵌套仓库的内容被同步了：${names.join(', ')}`);
  assert.ok(!names.includes('.dsh-chat-sync-ignore'), '本机专属的忽略文件不该进交付树');
  assert.equal(names.filter((n) => n === 'vendor' || n.startsWith('vendor/')).length, 0,
    '嵌套仓库被 info/exclude 排除，交付树里连 gitlink 都不该有');

  // —— 另一台机器改远端 ——
  const other = path.join(env.base, 'other');
  assert.equal((await gitAt(env, env.home, ['clone', '-q', '-b', `ws/${ws.id}`, remoteDir, other])).code, 0, 'clone 失败');
  fs.writeFileSync(path.join(other, 'from-remote.txt'), 'from remote\n');
  assert.equal((await gitAt(env, other, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'])).code, 0);
  assert.equal((await gitAt(env, other, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'remote change'])).code, 0);
  assert.equal((await gitAt(env, other, ['push', '-q', 'origin', `HEAD:refs/heads/ws/${ws.id}`])).code, 0, '远端推送失败');

  // —— 取回 ——
  const pullProgress = reporter.createLog();
  const store2 = env.stores.createPending();
  const pulled = await env.sync.pullWorkspace(pullProgress, env.cfg, ws, store2);

  assert.equal(pulled.error, undefined, `取回失败：${pulled.error}`);
  assert.equal(pulled.pulled, 'ff', `应走快进，实际 ${pulled.pulled}`);
  assert.deepEqual(pulled.applied, ['from-remote.txt'], `applied 不对：${JSON.stringify(pulled.applied)}`);
  assert.equal(fs.readFileSync(path.join(project, 'from-remote.txt'), 'utf8'), 'from remote\n',
    '取回的文件内容不对');
  // 本机原有内容与嵌套仓库都还在
  assert.equal(fs.readFileSync(path.join(project, 'README.md'), 'utf8'), 'hello\n');
  assert.equal(fs.readFileSync(path.join(inner, 'secret.txt'), 'utf8'), 'inner\n');
});

/* ================= 7. 冲突：留档 + 回退 + 走回调登记 ================= */

await step('pullWorkspace 冲突：登记一条 text-overlap，合并被中止，本机文件保持原样', async () => {
  const env = makeEnv('conflict');
  const { project, ws } = makeProject(env, 'proj');

  fs.writeFileSync(path.join(project, 'app.txt'), 'base\n');
  const remoteDir = path.join(env.base, 'remote.git');
  assert.equal((await gitAt(env, env.home, ['init', '--bare', '-q', '-b', 'main', remoteDir])).code, 0);
  env.cfg.remote = remoteDir;

  const pushed = await env.sync.pushWorkspace(reporter.createLog(), env.cfg, ws, { commits: [] }, env.stores.createPending());
  assert.equal(pushed.error, undefined, `首次推送失败：${pushed.error}`);

  // 远端那一侧改同一行
  const other = path.join(env.base, 'other');
  assert.equal((await gitAt(env, env.home, ['clone', '-q', '-b', `ws/${ws.id}`, remoteDir, other])).code, 0);
  fs.writeFileSync(path.join(other, 'app.txt'), 'remote\n');
  assert.equal((await gitAt(env, other, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'remote edit'])).code, 0);
  assert.equal((await gitAt(env, other, ['push', '-q', 'origin', `HEAD:refs/heads/ws/${ws.id}`])).code, 0);

  // 本机也改同一行
  fs.writeFileSync(path.join(project, 'app.txt'), 'local\n');

  const pulled = await env.sync.pullWorkspace(reporter.createLog(), env.cfg, ws, env.stores.createPending());

  assert.equal(pulled.error, 'conflict', `应报冲突，实际 ${JSON.stringify(pulled)}`);
  assert.equal(env.conflicts.length, 1, '应通过 recordConflict 回调登记恰好一条');
  const c = env.conflicts[0];
  assert.equal(c.repo, `ws:${ws.id}`);
  assert.equal(c.relPath, 'app.txt');
  assert.equal(c.reason, 'text-overlap');
  assert.equal(c.side, 'pull');
  assert.ok(Buffer.isBuffer(c.theirsRef) && c.theirsRef.toString('utf8') === 'remote\n',
    '远端版本应被留档下来供裁决时查看');
  assert.equal(fs.readFileSync(path.join(project, 'app.txt'), 'utf8'), 'local\n',
    '合并必须被中止，本机文件一个字节都不该改动');
});

/* ================= 8. 整个工作区被忽略 ================= */

await step('被忽略的工作区：push 与 pull 都跳过，且不建影子仓库', async () => {
  const env = makeEnv('ignored');
  const { project, ws } = makeProject(env, 'proj');
  env.stores.writeIgnore({ workspaces: [ws.id] });

  const push = await env.sync.pushWorkspace(reporter.createLog(), env.cfg, ws, { commits: [] }, env.stores.createPending());
  const pull = await env.sync.pullWorkspace(reporter.createLog(), env.cfg, ws, env.stores.createPending());

  assert.equal(push.ignored, true, 'push 应跳过被忽略的工作区');
  assert.equal(push.error, undefined);
  assert.equal(pull.ignored, true, 'pull 也应跳过被忽略的工作区（规格：不推不拉）');
  assert.equal(pull.error, undefined);
  assert.equal(fs.existsSync(path.join(env.home, 'workspace-repos', ws.id + '.git')), false,
    '被忽略的工作区不该建影子仓库');
  assert.equal(fs.existsSync(env.sync.ignoreFilePath(project)), false, '跳过时不该创建忽略文件');
});

finish();
