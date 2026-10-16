/**
 * GitPort 的 CLI 实现：spawn `git` / `gh`。
 *
 * 由旧 `lib/engine.js` 的 `gitEnv` / `git` / `gitW` / `gh` / `ghAvailable` 迁移而来，
 * 另外把 `ok()` 与 `authOrFetchError()` 收在这里导出。
 *
 * 三条容易踩的语义，实现里都保留了原注释：
 *  1. `opts.env` 与基础环境**合并**而不是替换 —— 交付提交靠它注入 `GIT_INDEX_FILE`；
 *  2. `inRepo` 的 cwd **必须是 worktree**（见该函数注释）；
 *  3. 代理变量先全部删掉再按配置注入，绝不把本机 `HTTP_PROXY` 漏给 git。
 */
import { exec } from '../process/exec.js';
import { ok } from '../../ports/git-port.js';
import { clip } from '../../shared/format.js';

export { ok };

/** 大小写各一份，git 与 libcurl 读的变量名不统一。 */
const PROXY_KEYS = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy'];

/**
 * 构造 GitPort。
 *
 * @param {{home?:string, getConfig?:() => object}} opts
 *   `home`   —— 主仓库（DSH HOME），`run` 的缺省 cwd；
 *   `getConfig` —— 取当前配置（读 `cfg.proxy`）；缺省视为空配置。
 */
export function createGitPort({ home, getConfig } = {}) {
  const baseCwd = home || process.cwd();
  const cfgOf = (override) => override ?? getConfig?.() ?? {};
  let missing = false;
  let ghChecked;

  function env(cfg = cfgOf()) {
    const e = { ...process.env };
    for (const k of PROXY_KEYS) delete e[k];
    const proxy = String(cfg?.proxy || '').trim();
    if (proxy) {
      for (const k of PROXY_KEYS) e[k] = proxy;
      e.NO_PROXY = e.NO_PROXY || '127.0.0.1,localhost';
    }
    // 远端要凭据而本机没有/过期时，立刻失败并给出明确报错，而不是弹凭据窗口卡住
    e.GIT_TERMINAL_PROMPT = '0';
    e.GIT_CREDENTIAL_NONINTERACTIVE = '1';
    e.GCM_INTERACTIVE = 'never';
    return e;
  }

  async function run(args, opts = {}) {
    const {
      cwd = null,
      timeoutMs = 180000,
      binary = false,
      onStderr = null,
      stdin = null,
      env: extraEnv = null,
      cfg = null,
    } = opts;
    const base = env(cfgOf(cfg));
    const r = await exec('git', args, {
      cwd: cwd || baseCwd,
      // 合并而非替换：交付提交在这里注入 GIT_INDEX_FILE，同时必须保留代理与
      // 非交互三件套，否则会对着一台没有 TTY 的机器弹凭据提示。
      env: extraEnv ? { ...base, ...extraEnv } : base,
      timeoutMs,
      binary,
      onStderr,
      stdin,
    });
    if (r.missing) missing = true;
    return r;
  }

  /**
   * 工作区影子仓库上的 git（`--git-dir` + `--work-tree`）。
   * cwd 必须设成工作树本身：否则相对 pathspec（`add -- <文件>`、`checkout --ours -- <文件>`）
   * 会以 DSH HOME 为基准解析，落到仓库外面而**静默失败**（git 不报错，只是什么也没做）。
   */
  function inRepo(gitdir, worktree, args, opts = {}) {
    return run(['--git-dir', gitdir, '--work-tree', worktree, ...args], { ...opts, cwd: worktree });
  }

  function gh(args, timeoutMs = 90000) {
    return exec('gh', args, { cwd: baseCwd, timeoutMs });
  }

  async function ghAvailable() {
    if (ghChecked === undefined) ghChecked = ok(await gh(['--version']));
    return ghChecked;
  }

  function gitMissing() {
    return missing;
  }

  return { run, inRepo, gh, ghAvailable, env, gitMissing };
}

/**
 * 把 git 的 fetch/push 报错翻成一句能指导操作的话。
 * 逐条照抄旧实现（含 `clip`），不要在调用点再拼错误文案。
 */
export { authOrFetchError } from '../../shared/git-errors.js';
