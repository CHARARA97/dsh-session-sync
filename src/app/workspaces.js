/**
 * 工作区同步用例：影子仓库、忽略规则、嵌套 git 仓库、推送与取回。
 *
 * 与主数据的区别只有一点：工作区的 git 仓库在 **DSH HOME 之外**
 * （`<HOME>/workspace-repos/<wsId>.git`，`core.worktree` 指向真实项目目录），
 * 推送到同一个远端的 `ws/<wsId>` 分支。除此之外，推送走的是**同一条交付提交路径**
 * （`deliverer.deliverWithRetry`）：本机项目文件不被改动，冲突停下来等裁决。
 *
 * 本模块不碰 IO：git 走 GitPort，文件走 FsPort，本机专属状态走 StoresPort，
 * DSH 布局（影子仓库在哪、会话标题）走 HostPort。两条唯一的内置依赖是
 * `node:path`（拼路径）——依赖规则允许的纯函数模块。
 *
 * 两处刻意与旧实现不同：
 *  1. `ensureIgnoreFile` 每次推送**只调一次**（旧的 `pushWorkspace` 连着调了两次，
 *     幂等所以没出错，但那是笔误）；
 *  2. `pullWorkspace` 也检查「整个工作区被忽略」（旧实现只在推送侧检查，
 *     取回侧会把被忽略的工作区照拉不误，与规格「不推不拉」不符）；
 *  3. 冲突不在这里 import 裁决模块 —— 由组合根把 `recordConflict` 回调注入进来，
 *     依赖方向保持单向（app 不知道 resolve 用例长什么样）。
 */

import path from 'node:path';

import { resolveWorkspacePath } from '../domain/paths.js';
import { unitKindOf, holdReasonText, sessionIdOfPath } from '../domain/unit.js';
import { mergeIgnoreRules } from '../domain/ignore.js';
import { isRegenerableCache } from '../shared/dsh-layout.js';
import { WORKSPACE_IGNORE_NAMES, WORKSPACE_IGNORE_TEMPLATE } from '../shared/defaults.js';
import { clip, ts } from '../shared/format.js';
import { normRel } from '../shared/paths.js';
import { ok } from '../ports/git-port.js';
import { readBlob } from './git-read.js';
import { logTransfer } from './log-transfer.js';

/**
 * 找嵌套 git 仓库时跳过的目录名。
 * 跳过依赖/构建目录，避免在大项目上把时间花在不可能放源码的地方。
 * （逐字照抄旧实现 `findNestedRepos` 的 SKIP 集合。）
 */
const NESTED_SKIP = new Set([
  'node_modules', '.git', '.pnpm-store', '.npm-cache', '.venv', 'venv',
  'dist', 'build', 'out', 'target', '.next', '.cache', '.tox', '__pycache__',
]);

/**
 * @param {object} deps
 * @param {import('../ports/git-port.js').GitPort} deps.git
 * @param {import('../ports/fs-port.js').FsPort} deps.fs
 * @param {import('../ports/stores-port.js').StoresPort} deps.stores
 * @param {import('../ports/host-port.js').HostPort} deps.host
 * @param {string} deps.home               DSH HOME（影子仓库与主仓库同在它下面）
 * @param {object} deps.zstd               ZstdPort（签名对齐；本模块不直接解压）
 * @param {{deliverWithRetry:Function}} deps.deliverer 由 app/deliver.js 装配
 * @param {string|null} [deps.userHome]    本机主目录（`os.homedir()` 的结果）。
 *   由调用方注入：app 层不允许 import `node:os`，而工作区路径重映射需要它。
 * @param {((store:object, conflict:object)=>Promise<object>)|null} [deps.recordConflict]
 *   登记一个待裁决项的**回调**（组合根注入，通常是 resolve 用例的实现）。
 *   形状与旧实现的 `engine.recordConflict(store, conflict)` 一致：
 *   `conflict = { repo, side, relPath, kind, reason, baseRef, theirsRef, localRef,
 *                 sessionId, title, state, workspaceLabel }`。
 *   没有注入时只写日志、不登记（保持本模块可独立使用）。
 * @param {Map<string,string>} [deps.decisions] 已记住的删除类裁决（`repo:path` → delete|keep）
 * @param {Map<string,string>} [deps.forced]    强制覆盖（`path` → ours|delete）
 * @param {(level:string,msg:string)=>void} [deps.log]
 */
export function createWorkspaceSync({
  git, fs, stores, host, home, zstd, deliverer,
  userHome = null,
  recordConflict = null,
  decisions = new Map(),
  forced = new Map(),
  log = () => {},
} = {}) {
  const record = typeof recordConflict === 'function' ? recordConflict : null;

  /* ================= 工作区影子仓库 ================= */

  function workspaceGitDir(wsId) {
    return host ? host.workspaceGitDir(wsId) : path.join(home, 'workspace-repos', String(wsId) + '.git');
  }

  function workspaceBranch(cfg, id) {
    return `${cfg?.workspaceBranchPrefix || 'ws'}/${id}`;
  }

  /**
   * 影子仓库的 `info/exclude` 绝对路径。
   *
   * 忽略规则写在这里而不是工作树里 —— 不往用户的真实项目文件夹里塞东西。
   * （测试与交接笔记里也叫它 "nestedIgnore"：嵌套 git 仓库的排除规则就写在这份文件里。）
   */
  function nestedIgnorePath(gitdir) {
    return path.join(gitdir, 'info', 'exclude');
  }

  /** 语义化别名：这就是影子仓库的 exclude 文件。 */
  const mirrorExcludePath = nestedIgnorePath;

  /**
   * 组装 `info/exclude` 的内容。
   *
   * 两种条目的写法**不同，绝不能一律加尾斜杠**（`*.log/` 是无效规则）：
   *   - 目录名                → 带尾斜杠（`.git/`、`node_modules/`、`a/b/`）
   *   - 用户的忽略规则        → 原样透传（含 `!` 例外、`*` 通配、注释由上游丢掉）
   *   - 忽略规则文件自身      → 原样（它是本机专属设置，不能跟着同步走）
   */
  function excludeText(wsId, realPath, cfg, nested) {
    const dirs = new Set(['.git']);
    for (const x of ['node_modules', '.pnpm-store', '.npm-cache', ...(cfg?.workspaceExtraIgnore || [])]) {
      const t = String(x || '').trim().replace(/^\/+|\/+$/g, '');
      if (t) dirs.add(t);
    }
    // 本次扫描发现的嵌套 git 仓库
    for (const np of nested || []) dirs.add(np);
    // 上次同步时由 git 自己报出来的 gitlink（`git add` 之后才发现的那种）
    for (const gp of (stores.knownGitlinks ? stores.knownGitlinks(wsId) : [])) {
      const t = String(gp || '').trim().replace(/^\/+|\/+$/g, '');
      if (t) dirs.add(t);
    }

    const userRules = ignoreRules(wsId, realPath);
    const lines = [
      '# 由 dsh-chat-sync 生成 —— 手工改动会在下次同步时被覆盖',
      `# 要加自己的规则，请编辑 ${ignoreFilePath(realPath)}`,
      '',
      '# 依赖目录 / 嵌套 git 仓库（自动排除）',
      ...[...dirs].map((d) => d + '/'),
      '',
    ];
    if (userRules.length) lines.push('# 本机忽略规则（来自忽略文件与配置）', ...userRules, '');
    lines.push('# 忽略规则文件本身不参与同步（它是本机专属设置）', ...WORKSPACE_IGNORE_NAMES, '');
    return lines.join('\n');
  }

  /**
   * 保证工作区有一个可推送的影子仓库。
   *
   * 逐条照抄旧 `ensureWorkspaceMirror`：
   *  1. 不存在则 `git init --bare` + 把 HEAD 指向 `ws/<id>` + `commit.gpgsign=false`；
   *  2. **每次**都重设 `core.bare=false` / `core.worktree` / 行尾策略 / 提交身份
   *     （换机器、换目录、配置漂移都靠这一步纠正）；
   *  3. 远端 origin 的增改 + 只跟随本工作区分支的 refspec；
   *  4. 写 `info/exclude`。
   *
   * @returns {Promise<{ok:true, gitdir:string, branch:string, nested:string[]}|{ok:false, error:string}>}
   */
  async function ensureMirror(ws, realPath, cfg) {
    const id = ws?.id;
    const gitdir = workspaceGitDir(id);
    const branch = workspaceBranch(cfg, id);

    try { fs.mkdirp(realPath); } catch { /* 目录不可用会在后面的 git 调用上报错 */ }
    fs.mkdirp(path.dirname(gitdir));

    if (!fs.exists(gitdir)) {
      const init = await git.run(['init', '--bare', gitdir]);
      if (!ok(init)) return { ok: false, error: `工作区影子仓库初始化失败：${clip(init.err || init.code)}` };
      await git.inRepo(gitdir, realPath, ['symbolic-ref', 'HEAD', 'refs/heads/' + branch]);
      await git.inRepo(gitdir, realPath, ['config', 'commit.gpgsign', 'false']);
    }

    const inRepo = (args, opts) => git.inRepo(gitdir, realPath, args, opts);
    await inRepo(['config', 'core.bare', 'false']);
    await inRepo(['config', 'core.worktree', realPath]);
    await inRepo(['config', 'core.autocrlf', 'false']);
    await inRepo(['config', 'core.safecrlf', 'false']);
    await inRepo(['config', 'user.name', cfg.gitUserName]);
    await inRepo(['config', 'user.email', cfg.gitUserEmail]);

    if (cfg.remote) {
      const cur = await inRepo(['remote', 'get-url', 'origin']);
      if (!ok(cur)) await inRepo(['remote', 'add', 'origin', cfg.remote]);
      else if (String(cur.out).trim().replace(/\/+$/, '') !== String(cfg.remote).replace(/\/+$/, '')) {
        await inRepo(['remote', 'set-url', 'origin', cfg.remote]);
      }
      // 只跟随本工作区的分支：默认 refspec 会把 ws/* 全拉下来
      await inRepo(['config', 'remote.origin.fetch', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
    }

    const nested = findNestedRepos(realPath);
    try {
      const exclPath = nestedIgnorePath(gitdir);
      fs.mkdirp(path.dirname(exclPath));
      fs.write(exclPath, excludeText(id, realPath, cfg, nested));
    } catch { /* 忽略规则写失败不阻断同步 */ }

    return { ok: true, gitdir, branch, nested };
  }

  /* ================= 嵌套 git 仓库（gitlink） ================= */

  /**
   * 找出工作区里嵌套的 git 仓库（有界深度）。
   *
   * 这些必须排除：父仓库会把它们记成 gitlink，工作树一有改动父仓库提交必失败；
   * 而自己还没提交过的空嵌套仓库连 gitlink 都记不上，只能靠扫描发现。
   *
   * 与旧实现的一点差别（端口形状所致）：FsPort 只给"目录项名字"，
   * 没有 README 所说的 `isDirectory()`。这里改为对每个孩子尝试 `readdir` ——
   * 对文件与空目录都返回 `[]`，于是索引扫描自然停住，结果与旧实现一致
   * （旧实现也要跳过软链接，代价是软链接环由 `maxDepth` 兜住）。
   */
  function findNestedRepos(root, maxDepth = 4, limit = 200) {
    const out = [];
    const walk = (dir, rel, depth) => {
      if (depth > maxDepth || out.length >= limit) return;
      for (const name of fs.readdir(dir)) {
        if (out.length >= limit) return;
        if (!name || name === '.' || name === '..') continue;
        if (NESTED_SKIP.has(name)) continue;
        const childRel = rel ? `${rel}/${name}` : name;
        const childAbs = path.join(dir, name);
        if (fs.exists(path.join(childAbs, '.git'))) { out.push(childRel); continue; }
        walk(childAbs, childRel, depth + 1);
      }
    };
    walk(root, '', 1);
    // 排序只为让日志与测试可复现（旧实现按文件系统返回顺序）
    return out.sort();
  }

  /**
   * 索引里 mode=160000 的条目就是嵌套 git 仓库（gitlink），父仓库提交必失败。
   *
   * `gitFor` 是**已绑定影子仓库**的 `(args, opts) => Promise<ExecResult>`；
   * `realPath` 只用于签名对齐，实际工作树由绑定决定。
   */
  async function discoverGitlinks(gitFor, realPath) {
    const r = await gitFor(['ls-files', '-s', '-z'], { timeoutMs: 300000 });
    if (!ok(r)) return [];
    const out = [];
    for (const rec of String(r.out).split('\0')) {
      if (!rec) continue;
      const tab = rec.indexOf('\t');
      if (tab < 0) continue;
      if (rec.slice(0, tab).split(' ')[0] === '160000') out.push(normRel(rec.slice(tab + 1)));
    }
    return out;
  }

  /**
   * 把「这个工作区里有几个独立的 git 仓库被排除掉了」说出来。
   *
   * 嵌套仓库不能跟着父目录一起同步（git 只记 gitlink，不带内容），所以只能排除。
   * 但沉默地排除会让人以为源码在同步 —— 实际没有。所以每次同步都明确报一句，
   * 并告诉对方：想同步它，就把那个目录作为独立工作区打开。
   */
  function reportNested(progress, label, nested, cfg) {
    if (!nested?.length) return;
    // 已经明确决定不同步的（写进 workspaceExtraIgnore 或工作区忽略文件）就不再念叨
    const silenced = new Set((cfg?.workspaceExtraIgnore || [])
      .map((x) => String(x || '').trim().replace(/^\/+|\/+$/g, '')).filter(Boolean));
    const todo = nested.filter((n) => !silenced.has(n));
    if (!todo.length) return;
    const shown = todo.slice(0, 3).join('、');
    progress.info('ws', `工作区「${label}」里有 ${todo.length} 个独立的 git 仓库（${shown}${todo.length > 3 ? '…' : ''}）：`
      + '它们的内容不随本工作区同步。想让源码也同步就把那个目录在 DSH 里作为工作区打开；'
      + '确定不需要同步的话，把路径写进 chat-sync.json 的 workspaceExtraIgnore，这里就不再提示。');
  }

  /* ================= 工作区忽略规则文件 ================= */

  /** 工作区忽略规则文件的绝对路径（用户在项目根目录下自己编辑的那个文件） */
  function ignoreFilePath(realPath) {
    return path.join(realPath, WORKSPACE_IGNORE_NAMES[0]);
  }

  /** 读工作区忽略规则文件的内容（不存在返回 ''） */
  function readIgnoreFile(realPath) {
    if (!fs.exists(ignoreFilePath(realPath))) return '';
    return fs.readText(ignoreFilePath(realPath)) ?? '';
  }

  /** 写工作区忽略规则文件（用户的文件，原样写入） */
  function writeIgnoreFile(realPath, content) {
    const p = ignoreFilePath(realPath);
    fs.mkdirp(path.dirname(p));
    fs.write(p, String(content ?? ''));
    return p;
  }

  /** 没有就创建一个带说明的忽略文件（用户可以随时自己编辑；只读他自己的文件） */
  function ensureIgnoreFile(realPath, cfg) {
    if (cfg?.createWorkspaceIgnoreFile === false) return null;
    const p = ignoreFilePath(realPath);
    try {
      if (fs.exists(p)) return p;
      fs.mkdirp(path.dirname(p));
      fs.write(p, WORKSPACE_IGNORE_TEMPLATE);
      log('info', `已创建 ${p}（写入不想同步的文件，gitignore 语法；该文件不参与同步）`);
      return p;
    } catch { return null; }
  }

  /**
   * 工作区里被忽略的规则（gitignore 语法）。
   * 两个来源：配置里的 `workspaceFiles[wsId]`，以及工作目录下用户自己编辑的忽略文件。
   * **配置在前、文件在后** —— 后者可以用 `!` 覆盖前者。
   */
  function ignoreRules(wsId, realPath) {
    const ignore = stores.loadIgnore();
    const fromConfig = Array.isArray(ignore?.workspaceFiles?.[wsId]) ? ignore.workspaceFiles[wsId] : [];
    const fileTexts = [];
    for (const name of WORKSPACE_IGNORE_NAMES) {
      const text = fs.readText(path.join(realPath, name));
      if (typeof text === 'string' && text) fileTexts.push(text);
    }
    return mergeIgnoreRules({ configRules: fromConfig, fileRules: fileTexts.join('\n') });
  }

  /* ================= 路径解析 ================= */

  /** 取一个 git 命令的输出（trim）；失败返回 null */
  async function out(gitFor, args, opts) {
    const r = await gitFor(args, opts);
    return ok(r) ? String(r.out).trim() : null;
  }

  /**
   * 工作区在本机的真实目录。
   * 优先级由 `domain/paths.js` 的纯函数决定；这里只负责把「覆盖、统一目录、
   * 本机主目录、存在性」四个输入凑齐（app 不读盘、不读 `os.homedir()`）。
   */
  function resolveRealPath(ws, cfg) {
    const overrides = stores.workspacePathOverrides ? stores.workspacePathOverrides() : {};
    return resolveWorkspacePath(ws, {
      override: overrides?.[ws.id] ?? null,
      workspaceBase: cfg?.workspaceBase || null,
      home: userHome,
      exists: (abs) => fs.exists(abs),
    });
  }

  /** 本机改动落成一个本地快照提交（只提交，不推送）。git 有未提交改动时会拒绝合并。 */
  async function snapshotLocalState(progress, cfg, gitFor, kindLabel) {
    const st = await gitFor(['status', '--porcelain']);
    if (!ok(st) || !String(st.out).trim()) return false;
    const count = String(st.out).split('\n').filter(Boolean).length;
    await gitFor(['add', '-A'], { timeoutMs: 900000 });
    const cm = await gitFor(['commit', '-m', `${cfg.commitMessage}: 取回前的本机快照 (${ts()})`]);
    if (!ok(cm)) {
      progress.warn('snapshot', `${kindLabel} 本机改动无法提交为快照：${clip(cm.err || cm.out)}`);
      return false;
    }
    progress.info('snapshot', `${kindLabel} 已将本机 ${count} 项改动提交为本地快照（仅本地提交，不上传）。`);
    return true;
  }

  /** from..to 之间变化的文件（用于取回后报告"写入 N 个文件"） */
  async function changedFiles(gitFor, from, to) {
    if (!from || !to || from === to) return [];
    const r = await gitFor(['diff', '--name-only', from, to], { timeoutMs: 300000 });
    if (!ok(r)) return [];
    return String(r.out).split('\n').map((s) => s.trim()).filter(Boolean);
  }

  /* ================= push ================= */

  /**
   * 推送一个工作区。
   *
   * @returns {Promise<{id:string, title:string, path:string|null, pushed?:boolean,
   *   committed?:boolean, branch?:string, delivered?:number, held?:number,
   *   nested?:number, ignored?:boolean, empty?:boolean, upToDate?:boolean, error?:string}>}
   */
  async function pushWorkspace(progress, cfg, ws, result, store) {
    const label = ws.title || path.basename(ws.path || '') || ws.id;
    const kindLabel = `工作区「${label}」`;

    if (stores.loadIgnore().workspaces.map(String).includes(String(ws.id))) {
      progress.info('ws', `工作区「${label}」在本机被忽略，跳过。`);
      return { id: ws.id, title: label, path: ws.path, ignored: true };
    }

    const resolved = resolveRealPath(ws, cfg);
    const realPath = resolved.path;
    if (!realPath) {
      progress.error('ws', `工作区「${label}」没有可用路径。`);
      return { id: ws.id, title: label, path: null, error: 'no-path' };
    }
    if (resolved.source === 'remapped') {
      progress.info('ws', `工作区「${label}」记录路径 ${resolved.recorded} 不存在，已按本机主目录调整为 ${realPath}`);
    }
    try { fs.mkdirp(realPath); } catch (e) {
      progress.error('ws', `工作区「${label}」目录不可用：${e?.message || e}`);
      return { id: ws.id, title: label, path: realPath, error: 'mkdir' };
    }

    const mirror = await ensureMirror(ws, realPath, cfg);
    if (!mirror.ok) {
      progress.error('ws', `${kindLabel}：${mirror.error}`);
      return { id: ws.id, title: label, path: realPath, error: mirror.error };
    }
    const { gitdir, branch, nested } = mirror;
    const gitFor = (args, opts) => git.inRepo(gitdir, realPath, args, opts);

    reportNested(progress, label, nested, cfg);
    ensureIgnoreFile(realPath, cfg);

    progress.step('ws', `${kindLabel}：暂存项目文件`);
    await gitFor(['add', '-A'], { timeoutMs: 600000 });

    // 嵌套 git 仓库（任意层级）会被记成 gitlink，父仓库提交必然失败
    // （尤其那些自己还没提交过的嵌套仓库）。让 git 自己报出哪些是 gitlink，
    // 从索引里摘掉并永久排除 —— 嵌套仓库由它自己的仓库管理，不参与同步。
    const links = await discoverGitlinks(gitFor, realPath);
    if (links.length) {
      await gitFor(['rm', '--cached', '-q', '--ignore-unmatch', '--', ...links], { timeoutMs: 300000 });
      if (stores.rememberGitlinks) stores.rememberGitlinks(ws.id, links);
      const shown = links.slice(0, 3).join('、');
      progress.warn('ws', `${kindLabel}里有 ${links.length} 个嵌套 git 仓库（${shown}${links.length > 3 ? '…' : ''}），已排除，不参与同步。`);
    }

    const st = await gitFor(['status', '--porcelain']);
    const changed = ok(st) ? String(st.out).split('\n').filter(Boolean) : [];
    let committed = false;
    if (changed.length) {
      const msg = `${cfg.commitMessage}: workspace ${label} (${ts()})`;
      const cm = await gitFor(['commit', '-m', msg]);
      if (!ok(cm)) {
        const err = `提交失败：${clip(cm.err || cm.out)}`;
        progress.error('ws', `${kindLabel}${err}`);
        return { id: ws.id, title: label, path: realPath, error: err, changed: changed.length };
      }
      committed = true;
      progress.info('ws', `${kindLabel}已提交 ${changed.length} 项改动。`);
      if (Array.isArray(result?.commits)) result.commits.push({ repo: `ws:${ws.id}`, message: msg });
    } else {
      progress.info('ws', `${kindLabel}无未提交的改动。`);
    }

    const fetch = await gitFor(['fetch', 'origin', '--prune', '--progress'], {
      timeoutMs: 900000,
      onStderr: (d) => logTransfer(progress, 'ws-fetch', d),
    });
    if (!ok(fetch)) {
      const probe = await gitFor(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { timeoutMs: 120000 });
      const remoteExists = ok(probe) && Boolean(String(probe.out).trim());
      if (remoteExists || !ok(probe)) {
        const err = `读取远端失败：${clip(fetch.err || fetch.code)}`;
        progress.error('ws', `${kindLabel}${err}`);
        return { id: ws.id, title: label, path: realPath, error: err, committed };
      }
      progress.info('ws', `${kindLabel}远端尚无该分支，执行首次上传。`);
    }

    const localHead = await out(gitFor, ['rev-parse', '--verify', 'HEAD']);
    if (!localHead) {
      progress.info('ws', `${kindLabel}无可提交内容，跳过（目标机器会自动创建该目录）。`);
      return { id: ws.id, title: label, path: realPath, empty: true, committed, nested: nested.length };
    }

    const ref = `refs/remotes/origin/${branch}`;
    const remoteHead = await out(gitFor, ['rev-parse', '--verify', ref]);

    // 远端还没有这个分支 → 首次上传，直接推本地历史
    if (!remoteHead) {
      const first = await gitFor(['push', '-u', 'origin', `HEAD:refs/heads/${branch}`, '--progress'], {
        timeoutMs: 1800000,
        onStderr: (d) => logTransfer(progress, 'ws-push', d),
      });
      if (!ok(first)) {
        const err = `首次上传失败：${clip(first.err || first.code)}`;
        progress.error('ws', `${kindLabel}${err}`);
        return { id: ws.id, title: label, path: realPath, error: err, committed };
      }
      progress.done('ws', `${kindLabel}已首次推送至 ${branch}。`);
      return { id: ws.id, title: label, path: realPath, pushed: true, committed, branch, nested: nested.length };
    }

    // 已有远端 → 走和主数据一样的「交付提交」：本机项目文件不被改动。
    // 注意 gitFor 必须绑定**影子仓库**：主仓库的 git 会推错地方。
    const ctx = {
      repo: `ws:${ws.id}`,
      git: gitFor,
      ref,
      branch,
      kindLabel,
      label,
      decisions,
      forced,
      ignore: () => false,
      worktree: realPath,
      commitMessage: cfg.commitMessage,
    };

    const refetch = async () => {
      const f = await gitFor(['fetch', 'origin', '--prune', '--progress'], {
        timeoutMs: 900000,
        onStderr: (d) => logTransfer(progress, 'ws-fetch', d),
      });
      return ok(f) ? { ok: true } : { ok: false, error: `${kindLabel}读取远端失败：${clip(f.err || f.code)}` };
    };

    const built = await deliverer.deliverWithRetry(progress, ctx, refetch);
    const held = await registerHeld(progress, built, ctx, store);
    if (!built.ok) {
      const err = built.error || '构造交付提交失败';
      progress.error('ws', `${kindLabel}${err}`);
      return { id: ws.id, title: label, path: realPath, error: err, committed, held };
    }
    if (!built.commit) {
      progress.info('ws', `${kindLabel}无可交付的新改动。`);
      return { id: ws.id, title: label, path: realPath, upToDate: true, committed, held, nested: nested.length };
    }
    progress.done('ws', `${kindLabel}已交付 ${built.delivered.length} 项改动到 ${branch}（本机文件未改动）。`);
    return {
      id: ws.id,
      title: label,
      path: realPath,
      pushed: true,
      committed,
      branch,
      delivered: built.delivered.length,
      held,
      nested: nested.length,
    };
  }

  /**
   * 把交付计划里"停手等裁决"的单元登记成待裁决项。
   * 没有注入 `recordConflict` 时只写日志 —— 本模块仍可独立使用。
   */
  async function registerHeld(progress, built, ctx, store) {
    const holds = built?.plan?.holds || [];
    if (!holds.length) return 0;
    for (const h of holds) {
      const unit = h.unit || { path: '' };
      const sid = sessionIdOfPath(unit.path);
      if (record && store) {
        const theirs = unit.theirs ? await readBlob(ctx.git, unit.theirs.sha) : null;
        await record(store, {
          repo: ctx.repo,
          side: 'delivery',
          relPath: unit.path,
          kind: unit.kind === 'session-log' ? 'session-log' : 'file',
          reason: h.reason,
          baseRef: null,
          theirsRef: theirs,
          localRef: null,
          sessionId: sid || null,
          title: sid && host?.readSessionTitle ? (host.readSessionTitle(sid) || '') : null,
          state: unit.state,
          workspaceLabel: ctx.label || null,
        });
      }
      progress.warn('conflict', `  ${ctx.kindLabel} ${unit.path}：${holdReasonText(h.reason)}；等待裁决。`);
    }
    return holds.length;
  }

  /* ================= pull ================= */

  /**
   * 取回一个工作区：快进优先，合不动的停下来等裁决（工作树回退到操作前）。
   *
   * @returns {Promise<{id:string, title:string, path:string|null, pulled?:string,
   *   applied?:string[], upToDate?:boolean, skipped?:string, error?:string}>}
   */
  async function pullWorkspace(progress, cfg, ws, store) {
    const label = ws.title || path.basename(ws.path || '') || ws.id;
    const kindLabel = `工作区「${label}」`;

    // 规格里「整个工作区被忽略」= 不建影子仓库、不推不拉。
    // 旧实现只在推送侧做了这个检查，取回侧漏了 —— 这里补上（见文件头说明）。
    if (stores.loadIgnore().workspaces.map(String).includes(String(ws.id))) {
      progress.info('ws', `${kindLabel}在本机被忽略，跳过。`);
      return { id: ws.id, title: label, path: ws.path, ignored: true };
    }

    const resolved = resolveRealPath(ws, cfg);
    const realPath = resolved.path;
    if (!realPath) {
      progress.error('ws', `${kindLabel}没有可用路径。`);
      return { id: ws.id, title: label, path: null, error: 'no-path' };
    }
    if (resolved.source === 'remapped') {
      progress.info('ws', `${kindLabel}记录路径 ${resolved.recorded} 不存在，已按本机主目录调整为 ${realPath}`);
    }
    try { fs.mkdirp(realPath); } catch {
      return { id: ws.id, title: label, path: realPath, error: 'mkdir' };
    }

    const mirror = await ensureMirror(ws, realPath, cfg);
    if (!mirror.ok) {
      progress.error('ws', `${kindLabel}：${mirror.error}`);
      return { id: ws.id, title: label, path: realPath, error: mirror.error };
    }
    const { gitdir, branch, nested } = mirror;
    const gitFor = (args, opts) => git.inRepo(gitdir, realPath, args, opts);
    reportNested(progress, label, nested, cfg);

    const fetch = await gitFor(['fetch', 'origin', '--prune', '--progress'], {
      timeoutMs: 1800000,
      onStderr: (d) => logTransfer(progress, 'ws-fetch', d),
    });
    if (!ok(fetch)) {
      const probe = await gitFor(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { timeoutMs: 120000 });
      if (!ok(probe) || String(probe.out).trim()) {
        const err = `读取远端失败：${clip(fetch.err || fetch.code)}`;
        progress.error('ws', `${kindLabel}${err}`);
        return { id: ws.id, title: label, path: realPath, error: err };
      }
      progress.info('ws', `${kindLabel}远端尚无该分支，无需取回。`);
      return { id: ws.id, title: label, path: realPath, skipped: 'no-remote' };
    }

    const remoteHead = await out(gitFor, ['rev-parse', '--verify', `refs/remotes/origin/${branch}`]);
    if (!remoteHead) {
      progress.info('ws', `${kindLabel}远端无内容。`);
      return { id: ws.id, title: label, path: realPath, skipped: 'no-remote' };
    }

    let localHead = await out(gitFor, ['rev-parse', '--verify', 'HEAD']);
    if (!localHead) {
      progress.step('ws', `${kindLabel}本机无内容，从远端整体取回`);
      const rs = await gitFor(['reset', '--hard', `origin/${branch}`], { timeoutMs: 600000 });
      if (!ok(rs)) {
        const err = `取回失败：${clip(rs.err || rs.code)}`;
        progress.error('ws', `${kindLabel}${err}`);
        return { id: ws.id, title: label, path: realPath, error: err };
      }
      const ls = await gitFor(['ls-files', '-z']);
      const applied = ok(ls) ? String(ls.out).split('\0').map((s) => s.trim()).filter(Boolean) : [];
      progress.done('ws', `${kindLabel}已取回至 ${realPath}`);
      return { id: ws.id, title: label, path: realPath, pulled: 'reset', applied };
    }

    if (localHead === remoteHead) {
      progress.info('ws', `${kindLabel}已是最新。`);
      return { id: ws.id, title: label, path: realPath, upToDate: true };
    }

    // 本机项目文件有未提交改动时，ff/merge 都会被 git 拒绝；先落一个本地快照。
    // 快照会产生一个新提交，所以之后必须重新读取 localHead，否则后面的
    // 「是否可快进」判断会基于过期的 HEAD 做出错误决定。
    await snapshotLocalState(progress, cfg, gitFor, kindLabel);
    localHead = (await out(gitFor, ['rev-parse', '--verify', 'HEAD'])) || localHead;

    const ancestor = await gitFor(['merge-base', '--is-ancestor', localHead, remoteHead]);
    if (ok(ancestor)) {
      progress.step('ws', `${kindLabel}快进至远端`);
      const mg = await gitFor(['merge', '--ff-only', `origin/${branch}`], { timeoutMs: 600000 });
      if (!ok(mg)) {
        const err = `快进失败：${clip(mg.err || mg.code)}`;
        progress.error('ws', `${kindLabel}${err}`);
        return { id: ws.id, title: label, path: realPath, error: err };
      }
      const after = await out(gitFor, ['rev-parse', '--verify', 'HEAD']);
      const applied = await changedFiles(gitFor, localHead, after);
      progress.done('ws', `${kindLabel}已快进至远端。`);
      return { id: ws.id, title: label, path: realPath, pulled: 'ff', applied };
    }

    progress.step('ws', `${kindLabel}合并远端改动`);
    const merged = await mergeWorkspaceWithRemote(progress, cfg, ws, store, {
      repo: `ws:${ws.id}`, gitdir, gitFor, branch, realPath, label, kindLabel, localHead,
    });
    if (merged === 'conflict') {
      progress.error('ws', `${kindLabel}存在冲突，已中止合并，本机文件未改动。`);
      return { id: ws.id, title: label, path: realPath, error: 'conflict' };
    }
    if (merged === 'error') return { id: ws.id, title: label, path: realPath, error: 'merge' };
    if (merged === 'uptodate') return { id: ws.id, title: label, path: realPath, upToDate: true };
    const after = await out(gitFor, ['rev-parse', '--verify', 'HEAD']);
    const applied = await changedFiles(gitFor, localHead, after);
    progress.done('ws', `${kindLabel}已与远端合并。`);
    return { id: ws.id, title: label, path: realPath, pulled: 'merge', applied };
  }

  /**
   * 把远端分支合并进工作区影子仓库。
   *
   * 与旧插件的关键差别：**冲突不自动取本机**。
   * 这里先把远端版本抄一份留档，然后 `git merge --abort`，让工作树停在与操作前
   * 完全一致的状态，由用户逐项裁决。
   *
   * `sessionId` / 标题这类"这是什么文件"的判断来自 domain（`unitKindOf`）与
   * host 端口（会话标题），这里只负责编排。
   *
   * @returns {Promise<'ok'|'uptodate'|'conflict'|'error'>}
   */
  async function mergeWorkspaceWithRemote(progress, cfg, ws, store, ctx) {
    const { repo, gitdir, gitFor, branch, label, kindLabel } = ctx;
    const ref = `origin/${branch}`;

    let localHead = await out(gitFor, ['rev-parse', '--verify', 'HEAD']);
    const remoteHead = await out(gitFor, ['rev-parse', '--verify', ref]);
    if (!remoteHead) return 'uptodate';
    if (localHead && localHead === remoteHead) return 'uptodate';

    if (!localHead) {
      // 本机还没有任何提交（换台电脑第一次取回）：先把本机现状落成一个初始快照，
      // 这样本机已有的项目文件不会在随后的合并里被当成「多余文件」抹掉。
      await gitFor(['add', '-A'], { timeoutMs: 900000 });
      const cm = await gitFor(['commit', '-m', `${cfg.commitMessage}: 加入同步前的本机快照 (${ts()})`]);
      if (!ok(cm)) {
        progress.info('merge', `${kindLabel}本机为空，直接采用远端内容。`);
        const rs = await gitFor(['reset', '--hard', ref], { timeoutMs: 1800000 });
        if (ok(rs)) return 'ok';
        progress.error('merge', `${kindLabel}采用远端内容失败：${clip(rs.err || rs.code)}`);
        return 'error';
      }
      progress.info('merge', `${kindLabel}本机现状已先提交为初始快照，再进行合并。`);
      localHead = await out(gitFor, ['rev-parse', '--verify', 'HEAD']);
      if (!localHead) return 'error';
    }

    const base = await gitFor(['merge-base', localHead, remoteHead]);
    const unrelated = !ok(base);
    if (unrelated) {
      progress.info('merge', `${kindLabel}与本机没有共同历史，按「合并两段独立历史」处理（双方同路径不同内容会列为冲突）。`);
    }

    const mg = await gitFor(['merge', '--no-edit', ...(unrelated ? ['--allow-unrelated-histories'] : []), ref], {
      timeoutMs: 1800000,
    });
    // MERGE_HEAD 存在 = 合并停在半路（有冲突）。这是唯一可靠的判据。
    const merging = fs.exists(path.join(gitdir, 'MERGE_HEAD'));
    if (ok(mg)) return 'ok';
    if (!merging) {
      progress.error('merge', `${kindLabel}合并失败：${clip(mg.err || mg.out || mg.code)}`);
      return 'error';
    }

    // —— 有冲突：留档远端版本，然后原样回退 ——
    const cf = await gitFor(['diff', '--name-only', '--diff-filter=U']);
    const conflicted = ok(cf) ? String(cf.out).split('\n').map((l) => l.trim()).filter(Boolean) : [];
    progress.warn('merge', `${kindLabel}有 ${conflicted.length} 项冲突，正在逐项处理…`);

    // 会话投影缓存是 DSH 自己会重建的派生数据，冲突时保留本机即可 —— 让它上升到
    // 「需要你裁决」只会制造噪音（旧的 dsh-chatsync 也是这么处理的）。
    const remaining = [];
    for (const rel of conflicted) {
      if (!rel || rel.includes('\0')) continue;
      if (isRegenerableCache(rel)) {
        await gitFor(['checkout', '--ours', '--', rel]);
        await gitFor(['add', '--', rel]);
        progress.info('merge', `  ${kindLabel}${rel}：派生缓存，采用本机版本（DSH 会重建）。`);
        continue;
      }
      remaining.push(rel);
    }
    if (!remaining.length) {
      const left = await gitFor(['diff', '--name-only', '--diff-filter=U']);
      if (ok(left) && !String(left.out).trim()) {
        const cm = await gitFor(['commit', '-m', `${cfg.commitMessage}: 合并远端（派生缓存采用本机版本） (${ts()})`], { timeoutMs: 600000 });
        if (ok(cm)) {
          progress.done('merge', `${kindLabel}已合并远端改动（只有可再生缓存冲突，已自动取本机）。`);
          return 'ok';
        }
      }
    }

    for (const rel of remaining) {
      const kind = unitKindOf(rel);
      const sid = sessionIdOfPath(rel);
      const theirs = await gitFor(['show', `MERGE_HEAD:${rel}`], { binary: true, timeoutMs: 300000 });
      if (record && store) {
        await record(store, {
          repo,
          side: 'pull',
          relPath: rel,
          kind: kind === 'session-log' ? 'session-log' : 'file',
          reason: kind === 'session-log' ? 'divergent-session-history' : 'text-overlap',
          baseRef: null,
          theirsRef: ok(theirs) ? theirs.out : null,
          localRef: null,
          sessionId: sid || null,
          title: sid && host?.readSessionTitle ? (host.readSessionTitle(sid) || '') : null,
          workspaceLabel: label,
        });
      }
      progress.warn('conflict', `  ${kindLabel}${rel}：${holdReasonText(kind === 'session-log' ? 'divergent-session-history' : 'text-overlap')}；本机文件未改动，等待裁决。`);
    }

    const abort = await gitFor(['merge', '--abort'], { timeoutMs: 300000 });
    if (!ok(abort)) {
      progress.error('merge', `回退合并失败：${clip(abort.err || abort.code)}；工作树可能仍处于合并中状态。`);
    } else {
      progress.info('merge', `${kindLabel}已回退到合并前状态，本机文件未改动。`);
    }
    return 'conflict';
  }

  return {
    ensureMirror,
    findNestedRepos,
    discoverGitlinks,
    reportNested,
    ignoreFilePath,
    readIgnoreFile,
    writeIgnoreFile,
    ensureIgnoreFile,
    ignoreRules,
    pushWorkspace,
    pullWorkspace,
    /* 便于测试与诊断：影子仓库的 info/exclude 在哪 */
    nestedIgnorePath,
    mirrorExcludePath,
  };
}
