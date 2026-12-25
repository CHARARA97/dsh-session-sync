/**
 * P1c 适配器层单测：git CLI / Node fs / zstd / reporter（以及底层的 exec）。
 *
 * 原则：**真的用临时目录**（`fs.mkdtempSync`），不碰真实的 ~/.dsh，也不依赖
 * ~/.gitconfig —— 需要身份的 git 命令要么先 `git config`，要么在命令行上带 `-c`。
 * 结束前清理临时目录（`process.on('exit')` 兜底，避免断言失败时留下垃圾）。
 *
 * 运行：node tests/unit/adapters.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { step, finish } from '../helpers/harness.mjs';

import { GIT_PORT_METHODS, ok } from '../../src/ports/git-port.js';
import { FS_PORT_METHODS } from '../../src/ports/fs-port.js';
import { ZSTD_PORT_METHODS, ZSTD_MAGIC } from '../../src/ports/zstd-port.js';
import { REPORTER_PORT_METHODS } from '../../src/ports/reporter-port.js';

import { exec } from '../../src/adapters/process/exec.js';
import { createGitPort } from '../../src/adapters/git-cli/index.js';
import { createFsPort } from '../../src/adapters/fs-node/index.js';
import { createZstdPort } from '../../src/adapters/zstd-node/index.js';
import { createReporterPort, ProgressLog, RunState } from '../../src/adapters/reporter/index.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-adapters-'));

/** 与实现里保持同一组的六个代理变量（大小写各一份）。 */
const PROXY_KEYS = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy'];

function cleanup() {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
}
process.on('exit', cleanup);

/* ================= 1. 端口方法完整性 ================= */

await step('四个适配器都实现了对应 *_PORT_METHODS 里的每一个方法', () => {
  const cases = [
    ['GitPort', createGitPort({ home: tmpRoot, getConfig: () => ({}) }), GIT_PORT_METHODS],
    ['FsPort', createFsPort(), FS_PORT_METHODS],
    ['ZstdPort', createZstdPort(), ZSTD_PORT_METHODS],
    ['ReporterPort', createReporterPort(), REPORTER_PORT_METHODS],
  ];
  for (const [label, impl, methods] of cases) {
    assert.ok(Array.isArray(methods) && methods.length > 0, `${label} 的方法清单是空的`);
    for (const m of methods) {
      assert.equal(typeof impl[m], 'function', `${label} 缺少端口方法 ${m}`);
    }
  }
});

/* ================= 2. fs 端口 ================= */

await step('fs.writeAtomic：内容正确、覆盖已存在文件、同目录不留 *.tmp-* 残留', () => {
  const p = createFsPort();
  const dir = path.join(tmpRoot, 'atomic');
  p.mkdirp(dir);
  const target = path.join(dir, 'session.v4.jsonl.zstd');

  p.writeAtomic(target, Buffer.from('first'));
  assert.deepEqual(p.read(target), Buffer.from('first'));

  // 覆盖已存在文件：要么旧内容、要么新内容，不能是拼接
  p.writeAtomic(target, Buffer.from('second'));
  assert.deepEqual(p.read(target), Buffer.from('second'));
  assert.equal(p.readText(target), 'second');

  // 大一点的二进制内容（rename 覆盖要完整）
  const big = randomBytes(4096);
  p.writeAtomic(target, big);
  assert.deepEqual(p.read(target), big);

  assert.deepEqual(p.readdir(dir), ['session.v4.jsonl.zstd'],
    `writeAtomic 留下了额外文件：${p.readdir(dir).join(', ')}`);

  // uniquePath：唯一、且与 prefix 同目录
  const u1 = p.uniquePath(path.join(dir, '.x.tmp-'), '');
  const u2 = p.uniquePath(path.join(dir, '.x.tmp-'), '');
  assert.notEqual(u1, u2, 'uniquePath 两次返回了同一个路径');
  assert.equal(path.dirname(u1), dir, 'uniquePath 没有停留在同一目录');
});

await step('fs.read/readdir/stat：不存在时分别返回 null / [] / null', () => {
  const p = createFsPort();
  const missing = path.join(tmpRoot, 'definitely-not-here');

  assert.equal(p.read(missing), null);
  assert.equal(p.readText(missing), null);
  assert.deepEqual(p.readdir(missing), []);
  assert.equal(p.stat(missing), null);
  assert.equal(p.exists(missing), false);

  // readdir 一个「文件」也返回 []（不是目录）
  const file = path.join(tmpRoot, 'a-file.txt');
  p.write(file, 'x');
  assert.deepEqual(p.readdir(file), []);

  // 存在时形状正确
  const st = p.stat(file);
  assert.ok(st && st.size === 1 && typeof st.mtimeMs === 'number');

  // unlink 不存在时静默
  p.unlink(missing);

  // rmdirRecursive 不存在时静默（force: true）
  p.rmdirRecursive(path.join(tmpRoot, 'no-such-dir'));
});

/* ================= 3. zstd 端口 ================= */

await step('zstd：往返、多帧拼接、截断帧返回 null、skippable frame 被跳过', () => {
  const z = createZstdPort();
  assert.equal(z.hasZstd(), true, '当前 Node 应支持 zstd；若为 false 说明运行时过旧');

  const text = 'hello 会话日志 ✓\n第二行';
  const frame = z.encode(text);
  assert.ok(Buffer.isBuffer(frame), 'encode 未返回 Buffer');
  assert.equal(z.isZstd(frame), true);
  assert.deepEqual(Buffer.from(ZSTD_MAGIC), frame.subarray(0, 4), '帧魔数与端口常量不一致');
  assert.equal(z.decode(frame).toString('utf8'), text);

  assert.equal(z.isZstd(Buffer.from('not-zstd-at-all')), false);
  assert.equal(z.isZstd(Buffer.alloc(0)), false);
  assert.equal(z.decode(Buffer.from('not-zstd-at-all')), null);

  // 多帧：会话日志是「一次追加一帧」，必须解成拼接结果
  const f1 = z.encode('AAA');
  const f2 = z.encode('BBB');
  assert.equal(z.decode(Buffer.concat([f1, f2])).toString('utf8'), 'AAABBB');

  // 截断帧：任一帧坏就整体判失败，绝不能返回半截内容
  assert.equal(z.decode(f1.subarray(0, f1.length - 1)), null, '截断帧必须返回 null');
  assert.equal(z.decode(Buffer.concat([f1, f2.subarray(0, f2.length - 1)])), null,
    '第二帧截断时也必须整体失败');

  // skippable frame 夹在两帧之间应被跳过
  const payload = Buffer.from('skip-me');
  const skippable = Buffer.alloc(8 + payload.length);
  skippable.writeUInt32LE(0x184D2A50, 0);
  skippable.writeUInt32LE(payload.length, 4);
  payload.copy(skippable, 8);
  assert.equal(z.decode(Buffer.concat([f1, skippable, f2])).toString('utf8'), 'AAABBB');

  // skippable frame 声明的长度越界 → null
  const badSkip = Buffer.alloc(8);
  badSkip.writeUInt32LE(0x184D2A50, 0);
  badSkip.writeUInt32LE(9999, 4);
  assert.equal(z.decode(Buffer.concat([f1, badSkip])), null);
});

await step('zstd.readFirstFrame：多帧文件只解第一帧（含 >64KiB 首帧的增长路径）', () => {
  const z = createZstdPort();
  const p = createFsPort();
  const dir = path.join(tmpRoot, 'zstd');
  p.mkdirp(dir);

  const small = path.join(dir, 'small.zst');
  fs.writeFileSync(small, Buffer.concat([z.encode('FIRST-FRAME'), z.encode('SECOND-FRAME')]));
  assert.equal(z.readFirstFrame(small).toString('utf8'), 'FIRST-FRAME');

  // 首帧压缩后仍 > 64KiB（用不可压缩的随机数据），强制走 4 倍增长分支
  const big = randomBytes(200 * 1024);
  const bigFrame = z.encode(big);
  assert.ok(bigFrame.length > 64 * 1024, `夹具无效：首帧只有 ${bigFrame.length} 字节`);
  const bigFile = path.join(dir, 'big.zst');
  fs.writeFileSync(bigFile, Buffer.concat([bigFrame, z.encode('tail')]));
  assert.deepEqual(z.readFirstFrame(bigFile), big);

  // 不存在 / 不是 zstd → null
  assert.equal(z.readFirstFrame(path.join(dir, 'nope.zst')), null);
  const plain = path.join(dir, 'plain.bin');
  fs.writeFileSync(plain, Buffer.from('plain text'));
  assert.equal(z.readFirstFrame(plain), null);
});

/* ================= 4. git CLI 端口 ================= */

await step('git.run：临时仓库里 rev-parse 成功、ok() 判定正确、opts.env 是合并不是替换', async () => {
  const p = createFsPort();
  const repo = path.join(tmpRoot, 'main-repo');
  p.mkdirp(repo);
  const git = createGitPort({ home: repo, getConfig: () => ({}) });

  const init = await git.run(['init', '-q', '-b', 'main']);
  assert.equal(ok(init), true, `git init 失败：${init.err}`);
  // 显式配置身份，不依赖 ~/.gitconfig
  assert.equal(ok(await git.run(['config', 'user.email', 'adapters@test'])), true);
  assert.equal(ok(await git.run(['config', 'user.name', 'adapters-test'])), true);

  const inside = await git.run(['rev-parse', '--is-inside-work-tree']);
  assert.equal(ok(inside), true, `rev-parse 失败：${inside.err}`);
  assert.equal(inside.out.trim(), 'true');
  assert.equal(typeof inside.out, 'string', 'binary 缺省时 out 应为 string');
  assert.equal(inside.missing, undefined, 'git 存在时不应有 missing 标志');

  const bad = await git.run(['rev-parse', '--verify', 'refs/heads/definitely-not-here']);
  assert.equal(ok(bad), false);
  assert.notEqual(bad.code, 0);
  assert.equal(git.gitMissing(), false);

  // 交付提交靠 opts.env 注入 GIT_INDEX_FILE：这里证明它是**合并**进基础环境而不是替换
  const ident = await git.run(['var', 'GIT_COMMITTER_IDENT'], {
    env: { GIT_COMMITTER_NAME: 'MergeTest', GIT_COMMITTER_EMAIL: 'merge@test' },
  });
  assert.equal(ok(ident), true, `git var 失败：${ident.err}`);
  assert.match(ident.out, /MergeTest/, 'opts.env 没有生效（被替换而不是合并？）');

  // cwd 缺省是 home
  const top = await git.run(['rev-parse', '--show-toplevel']);
  assert.equal(ok(top), true);
  assert.equal(fs.realpathSync(top.out.trim()), fs.realpathSync(repo));

  // binary: true 时 out 是 Buffer
  const bin = await git.run(['rev-parse', 'HEAD'], { binary: true });
  assert.equal(ok(bin), false, '空仓库还没有 HEAD');
  assert.ok(Buffer.isBuffer(bin.out));
});

await step('git.inRepo：裸仓库 + worktree 能读到工作树文件并提交', async () => {
  const p = createFsPort();
  const worktree = path.join(tmpRoot, 'ws-wt');
  p.mkdirp(worktree);
  p.write(path.join(worktree, 'a.txt'), 'hello from worktree\n');
  const gitdir = path.join(tmpRoot, 'ws-mirror.git');

  const git = createGitPort({ home: tmpRoot, getConfig: () => ({}) });
  assert.equal(ok(await git.run(['init', '--bare', gitdir])), true);

  // 与旧 ensureWorkspaceMirror 的装配方式一致
  assert.equal(ok(await git.inRepo(gitdir, worktree, ['config', 'core.bare', 'false'])), true);
  assert.equal(ok(await git.inRepo(gitdir, worktree, ['config', 'core.worktree', worktree])), true);
  assert.equal(ok(await git.inRepo(gitdir, worktree, ['config', 'user.email', 'adapters@test'])), true);
  assert.equal(ok(await git.inRepo(gitdir, worktree, ['config', 'user.name', 'adapters-test'])), true);

  // inRepo 的目的就是让相对 pathspec 生效
  const added = await git.inRepo(gitdir, worktree, ['add', '--', 'a.txt']);
  assert.equal(ok(added), true, `inRepo add 失败：${added.err}`);

  const ls = await git.inRepo(gitdir, worktree, ['ls-files']);
  assert.equal(ok(ls), true);
  assert.deepEqual(ls.out.split('\n').map((l) => l.trim()).filter(Boolean), ['a.txt']);

  const cm = await git.inRepo(gitdir, worktree, ['commit', '-q', '-m', 'init']);
  assert.equal(ok(cm), true, `inRepo commit 失败：${cm.err}`);

  const shown = await git.inRepo(gitdir, worktree, ['show', 'HEAD:a.txt']);
  assert.equal(ok(shown), true);
  assert.equal(shown.out, 'hello from worktree\n');

  // status 也读的是这个 worktree
  p.write(path.join(worktree, 'b.txt'), 'new\n');
  const st = await git.inRepo(gitdir, worktree, ['status', '--porcelain']);
  assert.equal(ok(st), true);
  assert.match(st.out, /\?\? b\.txt/);
});

await step('git.env：代理六件套按配置注入、按空配置删除，非交互三件套恒定', () => {
  const saved = {};
  for (const k of PROXY_KEYS) {
    saved[k] = process.env[k];
    process.env[k] = 'http://ambient.invalid:1';
  }
  const savedNoProxy = process.env.NO_PROXY;
  try {
    const git = createGitPort({ home: tmpRoot, getConfig: () => ({}) });

    // 空配置：六个代理变量必须被**删除**（不能把本机代理漏给 git）
    const off = git.env({});
    for (const k of PROXY_KEYS) {
      assert.equal(Object.prototype.hasOwnProperty.call(off, k), false, `env({}) 未删除 ${k}`);
    }
    assert.equal(off.GIT_TERMINAL_PROMPT, '0');
    assert.equal(off.GIT_CREDENTIAL_NONINTERACTIVE, '1');
    assert.equal(off.GCM_INTERACTIVE, 'never');

    // 配置了代理：六个都指向它，并且不动 process.env 本身
    const on = git.env({ proxy: 'http://127.0.0.1:7890' });
    for (const k of PROXY_KEYS) {
      assert.equal(on[k], 'http://127.0.0.1:7890', `${k} 未被设置成代理`);
    }
    assert.equal(on.NO_PROXY, '127.0.0.1,localhost');
    assert.equal(on.GIT_TERMINAL_PROMPT, '0');
    assert.equal(process.env.HTTP_PROXY, 'http://ambient.invalid:1', 'env() 不应改动 process.env');

    // 已有 NO_PROXY 时不覆盖
    process.env.NO_PROXY = 'example.com';
    assert.equal(git.env({ proxy: 'http://127.0.0.1:7890' }).NO_PROXY, 'example.com');

    // 缺省 cfg 走 getConfig()
    const git2 = createGitPort({ home: tmpRoot, getConfig: () => ({ proxy: 'http://from-config:1' }) });
    assert.equal(git2.env().HTTPS_PROXY, 'http://from-config:1');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    if (savedNoProxy === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = savedNoProxy;
  }
});

/* ================= 5. exec 底层 ================= */

await step('exec：可执行文件不存在时 resolve 出 missing，不抛', async () => {
  const r = await exec('definitely-not-a-real-binary-xyz', ['--version']);
  assert.equal(r.code, -1);
  assert.equal(r.missing, true);
  assert.equal(typeof r.err, 'string');
  assert.equal(r.out, '');

  // 正常命令：stdout 收全、code 0
  const echo = await exec(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("err")']);
  assert.equal(echo.code, 0);
  assert.equal(echo.out, 'out');
  assert.equal(echo.err, 'err');

  // onStderr 回调
  const seen = [];
  await exec(process.execPath, ['-e', 'process.stderr.write("chunk")'], { onStderr: (c) => seen.push(c) });
  assert.deepEqual(seen, ['chunk']);
});

/* ================= 6. reporter 端口 ================= */

await step('reporter：环形上限、since 增量、n 单调、RunState.summary 字段齐全', () => {
  const rep = createReporterPort();
  const log = rep.createLog(3);
  assert.equal(log.limit, 3);

  for (let i = 1; i <= 5; i += 1) log.info('stage' + i, 'line ' + i);

  const all = log.all();
  assert.equal(all.length, 3, '环形上限没有生效');
  assert.deepEqual(all.map((e) => e.n), [3, 4, 5], 'n 不单调或淘汰的不是最旧的');
  assert.equal(log.next, 6, 'next 应继续单调递增（不复用被淘汰的序号）');

  assert.deepEqual(log.since(2).map((e) => e.n), [3, 4, 5]);
  assert.deepEqual(log.since(4).map((e) => e.n), [5]);
  assert.deepEqual(log.since(5), []);
  assert.deepEqual(log.since(0).map((e) => e.n), [3, 4, 5]);

  const last = log.last();
  assert.equal(last.n, 5);
  assert.equal(last.level, 'info');
  assert.equal(last.stage, 'stage5');
  assert.equal(last.text, 'line 5');
  assert.equal(typeof last.t, 'number');

  // 各级别与 extra
  assert.equal(log.push('warn', 's', 'x', { files: 2 }).level, 'warn');
  assert.deepEqual(log.last().extra, { files: 2 });
  assert.equal(log.warn('s', 'x').level, 'warn');
  assert.equal(log.error('s', 'x').level, 'error');
  assert.equal(log.done('s', 'x').level, 'done');
  assert.equal(log.step('s', 'x').level, 'step');
  assert.equal(log.info('s', 'x').stage, 's');
  assert.equal(log.info('s', 42).text, '42', 'text 应被 String() 化');

  // clear 复位
  log.clear();
  assert.deepEqual(log.all(), []);
  assert.equal(log.next, 1);
  assert.equal(log.last(), null);

  // 缺省上限 4000
  assert.equal(rep.createLog().limit, 4000);
  assert.equal(new ProgressLog().limit, 4000);

  // RunState.summary：字段一字不差（UI 与旧测试依赖这个形状）
  const run = rep.createRun({ runId: 'r1', direction: 'push', scope: 'all', reason: 'web' });
  assert.ok(run instanceof RunState);
  assert.ok(run.progress instanceof ProgressLog);

  const s = run.summary();
  assert.deepEqual(Object.keys(s).sort(), [
    'direction', 'durationMs', 'error', 'finishedAt', 'last', 'reason',
    'result', 'runId', 'running', 'scope', 'startedAt', 'transfer',
  ]);
  assert.equal(s.transfer, null, '未开始传输时 transfer 应为 null');
  assert.equal(s.runId, 'r1');
  assert.equal(s.direction, 'push');
  assert.equal(s.scope, 'all');
  assert.equal(s.reason, 'web');
  assert.equal(s.running, true);
  assert.equal(s.finishedAt, null, 'finishedAt 为 0 时应输出 null');
  assert.equal(s.error, null);
  assert.equal(s.result, null);
  assert.equal(s.last, null);
  assert.ok(s.startedAt > 0);
  assert.ok(s.durationMs >= 0);

  run.progress.info('x', 'y');
  run.running = false;
  run.finishedAt = Date.now();
  const s2 = run.summary();
  assert.equal(s2.running, false);
  assert.equal(typeof s2.finishedAt, 'number');
  assert.equal(s2.last.text, 'y');

  // reason 缺省是空串（不是 undefined）
  assert.equal(rep.createRun({ runId: 'r2', direction: 'pull', scope: 'session' }).summary().reason, '');
});

cleanup();
finish();
