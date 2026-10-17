/**
 * 工作区同步用例 —— 组合根。
 *
 * 与主数据的区别只有一点：工作区的 git 仓库在 **DSH HOME 之外**
 * （`<HOME>/workspace-repos/<wsId>.git`，`core.worktree` 指向真实项目目录），
 * 推送到同一个远端的 `ws/<wsId>` 分支。除此之外，推送走的是**同一条交付提交路径**
 * （`deliverer.deliverWithRetry`）：本机项目文件不被改动，冲突停下来等裁决。
 *
 * 本模块不碰 IO：git 走 GitPort，文件走 FsPort，本机专属状态走 StoresPort，
 * DSH 布局（影子仓库在哪、会话标题）走 HostPort。本文件与各子模块都不需要任何 node: 内置模块。
 *
 * 两处刻意与旧实现不同：
 *  1. `ensureIgnoreFile` 每次推送**只调一次**（旧的 `pushWorkspace` 连着调了两次，
 *     幂等所以没出错，但那是笔误）；
 *  2. `pullWorkspace` 也检查「整个工作区被忽略」（旧实现只在推送侧检查，
 *     取回侧会把被忽略的工作区照拉不误，与规格「不推不拉」不符）；
 *  3. 冲突不在这里 import 裁决模块 —— 由组合根把 `recordConflict` 回调注入进来，
 *     依赖方向保持单向（app 不知道 resolve 用例长什么样）。
 *
 * 文件分工（"该放哪里"一眼可见）：
 *   mirror.js       影子仓库位置 / info-exclude / 嵌套 git 仓库
 *   ignore-file.js  忽略规则文件与规则合并
 *   push.js         pushWorkspace
 *   pull.js         pullWorkspace（含合并与冲突回退）
 *   index.js（本文件）共享的路径与 git 小工具 + 装配，**导出面与拆分前完全一致**
 */
import { resolveWorkspacePath } from '../../domain/paths.js';
import { ok } from '../../ports/git-port.js';
import { ts, clip } from '../../shared/format.js';
import { createWorkspaceMirror } from './mirror.js';
import { createWorkspaceIgnoreFile } from './ignore-file.js';
import { createWorkspacePush } from './push.js';
import { createWorkspacePull } from './pull.js';

/**
 * @param {object} deps
 * @param {import('../../ports/git-port.js').GitPort} deps.git
 * @param {import('../../ports/fs-port.js').FsPort} deps.fs
 * @param {import('../../ports/stores-port.js').StoresPort} deps.stores
 * @param {import('../../ports/host-port.js').HostPort} deps.host
 * @param {string} deps.home               DSH HOME（影子仓库与主仓库同在它下面）
 * @param {object} deps.zstd               ZstdPort（签名对齐；本模块不直接解压）
 * @param {{deliverWithRetry:Function}} deps.deliverer 由 app/delivery/deliver.js 装配
 * @param {string|null} [deps.userHome]    本机主目录（`os.homedir()` 的结果）。
 *   由调用方注入：app 层不允许 import `node:os`，而工作区路径重映射需要它。
 * @param {((store:object, conflict:object)=>Promise<object>)|null} [deps.recordConflict]
 *   登记一个待裁决项的**回调**（组合根注入，通常是 conflicts 用例的实现）。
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

  /* ================= 共享的路径与 git 小工具 ================= */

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
    progress.info('snapshot', `${kindLabel} 已将本机 ${count} 项改动提交为本机快照（仅本机提交，不上传）。`);
    return true;
  }

  /** from..to 之间变化的文件（用于取回后报告"写入 N 个文件"） */
  async function changedFiles(gitFor, from, to) {
    if (!from || !to || from === to) return [];
    const r = await gitFor(['diff', '--name-only', from, to], { timeoutMs: 300000 });
    if (!ok(r)) return [];
    return String(r.out).split('\n').map((s) => s.trim()).filter(Boolean);
  }

  /* ================= 装配各子模块 ================= */

  const ignoreFile = createWorkspaceIgnoreFile({ fs, stores, log });

  const mirror = createWorkspaceMirror({
    git, fs, stores, host, home, log,
    ignoreRules: ignoreFile.ignoreRules,
    ignoreFilePath: ignoreFile.ignoreFilePath,
  });

  const pushModule = createWorkspacePush({
    git, fs, stores, host, deliverer, decisions, forced, record, log,
    resolveRealPath, out,
    ensureMirror: mirror.ensureMirror,
    discoverGitlinks: mirror.discoverGitlinks,
    reportNested: mirror.reportNested,
    ensureIgnoreFile: ignoreFile.ensureIgnoreFile,
  });

  const pullModule = createWorkspacePull({
    git, fs, stores, host, record, log,
    resolveRealPath, out, snapshotLocalState, changedFiles,
    ensureMirror: mirror.ensureMirror,
    reportNested: mirror.reportNested,
  });

  const {
    ensureMirror, findNestedRepos, discoverGitlinks, reportNested,
    nestedIgnorePath, mirrorExcludePath,
  } = mirror;
  const { ignoreFilePath, readIgnoreFile, writeIgnoreFile, ensureIgnoreFile, ignoreRules } = ignoreFile;
  const { pushWorkspace } = pushModule;
  const { pullWorkspace } = pullModule;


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
