/**
 * GitPort —— 所有 git / gh 调用的唯一入口。
 *
 * 实现：[src/adapters/git-cli/index.js](../adapters/git-cli/index.js)（spawn `git` / `gh`）。
 * 存在的理由：domain 不碰 IO；app 用例要能在测试里换成假 git，从而脱离真实仓库单测。
 *
 * 实现必须遵守的语义（app 层依赖这些细节，不是建议）：
 *  - `run` 的 cwd 缺省为主仓库（DSH HOME）；
 *  - 环境变量：先清空 `HTTP(S)_PROXY` / `ALL_PROXY`（大小写各一份），再按配置注入代理，
 *    并强制非交互：`GIT_TERMINAL_PROMPT=0`、`GIT_CREDENTIAL_NONINTERACTIVE=1`、`GCM_INTERACTIVE=never`；
 *  - `opts.env` 与基础环境**合并**而不是替换 —— 交付提交靠它注入 `GIT_INDEX_FILE`；
 *  - 永远 resolve、不抛；`missing: true` 表示可执行文件不存在（用于识别未安装 git/gh）；
 *  - 超时后杀进程，`err` 末尾追加 `(killed: timeout)`。
 *
 * @typedef {{code:number, out:string|Buffer, err:string, missing?:boolean}} ExecResult
 * @typedef {{cwd?:string, env?:Record<string,string>, timeoutMs?:number, binary?:boolean,
 *            onStderr?:((chunk:string)=>void)|null, stdin?:string|Buffer|null}} ExecOpts
 *
 * @typedef {object} GitPort
 * @property {(args:string[], opts?:ExecOpts) => Promise<ExecResult>} run
 *   在主仓库里执行（cwd = home）。
 * @property {(gitdir:string, worktree:string, args:string[], opts?:ExecOpts) => Promise<ExecResult>} inRepo
 *   在工作区影子仓库里执行：自动前缀 `--git-dir <gitdir> --work-tree <worktree>`，
 *   并且 **cwd 必须是 worktree** —— 否则相对 pathspec（`add -- <文件>`）会以 HOME 为基准解析，
 *   落到仓库外面而静默失败。
 * @property {(args:string[], timeoutMs?:number) => Promise<ExecResult>} gh
 * @property {() => Promise<boolean>} ghAvailable
 * @property {(cfg:object) => Record<string,string>} env
 *   构造基础 git 环境（代理 + 非交互三件套）。交付提交用它再叠加 `GIT_INDEX_FILE`。
 * @property {() => boolean} gitMissing
 *   至今是否观测到 git 可执行文件缺失。
 */

/** 端口必须实现的方法名；由 tests/unit/ports.test.mjs 断言。 */
export const GIT_PORT_METHODS = ['run', 'inRepo', 'gh', 'ghAvailable', 'env', 'gitMissing'];

/** 判断一次 git 调用是否成功（唯一判定处，避免各处写 `r.code === 0`）。 */
export function ok(r) {
  return Boolean(r) && r.code === 0;
}

export {};
