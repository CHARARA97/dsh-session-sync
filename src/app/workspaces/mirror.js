/**
 * 工作区影子仓库：位置、`info/exclude`、嵌套 git 仓库的发现与提示。
 *
 * 为什么单独一层：工作区的 git 仓库在 **DSH HOME 之外**
 * （`<HOME>/workspace-repos/<wsId>.git`，`core.worktree` 指向真实项目目录），
 * 而"哪些东西不能进这个仓库"（依赖目录、嵌套 git 仓库、本机忽略规则）是一门
 * 独立的学问 —— 写错一个尾斜杠就会让 `*.log/` 这种无效规则静默失效。
 * 推送/取回的流程不该被这些细节淹没。
 */
import path from 'node:path';
import { WORKSPACE_IGNORE_NAMES } from '../../shared/defaults.js';
import { clip } from '../../shared/format.js';
import { normRel } from '../../shared/paths.js';
import { ok } from '../../ports/git-port.js';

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
 * @param {{git:object, fs:object, stores:object, host:object, home:string,
 *          ignoreRules:Function, ignoreFilePath:Function}} deps
 *   `ignoreRules` / `ignoreFilePath` 由 workspaces/index.js 注入（实现在 ignore-file.js）：
 *   影子仓库的 exclude 文件要原样带上用户的规则，并在注释里指出该编辑哪个文件，
 *   但忽略规则文件叫什么、怎么解析只有一份实现。
 */
export function createWorkspaceMirror({ git, fs, stores, host, home, ignoreRules, ignoreFilePath, log = () => {} }) {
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
    } catch (e) {
      // 这里**绝不能静默**：exclude 没写成功意味着嵌套 git 仓库与用户声明的忽略规则
      // 都会照常被同步进远端。曾经因为一个引用了未定义标识符的 bug 被这个 catch 吞掉，
      // 直到集成测试发现「嵌套仓库被同步了」才暴露出来。
      log('warn', `工作区「${realPath}」的忽略规则写入失败（${String(e?.message || e)}）：`
        + '本次同步可能将嵌套 git 仓库或本应忽略的文件一并上传至远端。');
    }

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
      + '它们的内容不随本工作区同步。如需同步该目录的源码，请在 DSH 中将其作为独立工作区打开；'
      + '如无需同步，可将路径写入 chat-sync.json 的 workspaceExtraIgnore，此后不再提示。');
  }

  return {
    ensureMirror,
    findNestedRepos,
    discoverGitlinks,
    reportNested,
    nestedIgnorePath,
    mirrorExcludePath,
    workspaceGitDir,
    workspaceBranch,
  };
}
