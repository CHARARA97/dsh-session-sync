/**
 * 组装根 —— **唯一**允许"什么都知道"的地方。
 *
 * 职责：把适配器实例化、把用例接起来、解决它们之间的循环依赖（工作区用例要登记冲突，
 * 裁决用例要操作工作区，用一个延迟解析的引用打破环），最后导出一个门面。
 *
 * 门面刻意**保持旧 SyncEngine 的公开方法名与形状**：index.js 与既有的集成测试
 * 不用改一行就能跑在新结构上 —— 这是我们重构期间唯一的回归保险。
 */
import os from 'node:os';

import { createFsPort } from '../adapters/fs-node/index.js';
import { createGitPort } from '../adapters/git-cli/index.js';
import { createZstdPort } from '../adapters/zstd-node/index.js';
import { createStoresPort } from '../adapters/stores-file/index.js';
import { createHostPort } from '../adapters/host-dsh/index.js';
import { createReporterPort } from '../adapters/reporter/index.js';

import { createRepoSetup } from '../app/repo-setup.js';
import { createDeliverer } from '../app/delivery/deliver.js';
import { createPush } from '../app/push.js';
import { createPull } from '../app/pull.js';
import { createAlign } from '../app/align.js';
import { createRunManager } from '../app/run-manager.js';
import { createWorkspaceSync } from '../app/workspaces/index.js';
import { createResolver } from '../app/conflicts/index.js';
import { createStatus } from '../app/status.js';
import { createSessionRepair } from '../app/session-repair.js';
import { resolveWorkspacePath as resolveWsPath } from '../domain/paths.js';
import { ok } from '../ports/git-port.js';

/**
 * @param {{home:string, overrides?:object, log?:(level:string,msg:string)=>void}} deps
 */
export function createEngine({ home, overrides = {}, log = () => {} }) {
  if (!home) throw new Error('createEngine 需要 home（DSH_HOME 绝对路径）');
  const userHome = os.homedir();

  /* ---------- 适配器 ---------- */
  const fs = createFsPort();
  const zstd = createZstdPort();
  const stores = createStoresPort({ home, fs, overrides, log });
  const git = createGitPort({ home, getConfig: () => stores.loadConfig() });
  const host = createHostPort({ home, fs, zstd });
  const reporter = createReporterPort();

  /* ---------- 用例 ---------- */
  const repoSetup = createRepoSetup({ git, fs, stores, home, log });
  const deliverer = createDeliverer({ git, fs, stores, home, zstd });
  const sessionRepair = createSessionRepair({
    git, fs, stores, home, zstd,
    progressFactory: () => reporter.createLog(),
  });

  // 工作区用例与裁决用例互相需要：用延迟引用打破环（两边都只在被调用时才解析）
  const refs = {};
  const workspaces = createWorkspaceSync({
    git, fs, stores, host, home, userHome, zstd, deliverer, repoSetup,
    recordConflict: (store, rec) => refs.resolver.recordConflict(store, rec),
  });
  const resolver = createResolver({
    git, fs, stores, host, home, userHome, zstd, deliverer, repoSetup, reporter,
    cfgProvider: () => stores.loadConfig(),
    workspaceSync: () => refs.workspaces,
  });
  refs.workspaces = workspaces;
  refs.resolver = resolver;

  const align = createAlign({ git, stores, repoSetup });

  const push = createPush({
    git, fs, stores, host, home, zstd, deliverer, repoSetup, workspaceSync: workspaces,
    recordHeldUnits: (...a) => resolver.recordHeldUnits(...a),
  });
  const pull = createPull({
    git, fs, stores, host, home, zstd, repoSetup, workspaceSync: workspaces,
    recordConflict: (...a) => resolver.recordConflict(...a),
  });

  const runs = createRunManager({
    git, stores, reporter,
    recoverInterruptedMerge: (progress) => sessionRepair.recoverInterruptedMerge(progress),
    push: (run, opts, cfg) => push.push(run, opts, cfg),
    pull: (run, opts, cfg) => pull.pull(run, opts, cfg),
  });

  const status = createStatus({
    git, fs, stores, host, home, userHome,
    getRunState: () => ({
      running: runs.busy,
      lastRun: runs.lastRun ? runs.lastRun.summary() : null,
      current: runs.currentRun && runs.currentRun.running ? runs.currentRun.summary() : null,
    }),
  });

  /* ---------- 门面：保持既有宿主/测试调用面 ---------- */
  const engine = {
    home,
    // 运行
    get busy() { return runs.busy; },
    get currentRun() { return runs.currentRun; },
    get lastRun() { return runs.lastRun; },
    execute: (opts) => runs.execute(opts),
    start: (opts) => runs.start(opts),

    // 配置
    configPath: () => stores.configPath(),
    legacyConfigPath: () => stores.legacyConfigPath(),
    loadConfig: () => stores.loadConfig(),
    writeConfig: (patch) => stores.writeConfig(patch),
    ignoreConfig: () => stores.loadIgnore(),
    writeIgnoreConfig: (patch) => stores.writeIgnore(patch),
    ignoreConfigPath: () => stores.ignoreConfigPath(),

    // git 直通（少量校验用，例如 check-ref-format）
    git: (args, opts) => git.run(args, opts),
    ok,
    gitMissing: () => git.gitMissing(),
    ghAvailable: () => git.ghAvailable(),

    // 只读视图
    status: () => status.status(),
    unitStates: (limit) => status.unitStates(limit),
    localSessions: () => host.localSessions(),

    // 冲突
    listPending: () => stores.listPending(),
    // 下面这几个是**薄转发**，只为让既有的白盒回归测试（它们在直接验证不变量）
    // 不必改写成另一套调用方式；没有第二份实现。
    newPendingStore: () => stores.createPending(),
    savePending: (store) => stores.savePending(store),
    recordConflict: (store, rec) => resolver.recordConflict(store, rec),
    sessionToWorkspace: () => host.sessionToWorkspace(),
    unitDecision: (key) => resolver.unitDecision(key),
    clearPending: (id) => stores.clearPending(id),
    clearPendingForPath: (repo, rel) => stores.clearPendingForPath(repo, rel),
    resolveConflicts: (input) => resolver.resolveConflicts(input),
    forceUnit: (rel, mode) => resolver.forceUnit(rel, mode),
    pendingPathSet: (repo) => resolver.pendingPathSet(repo),
    pathIsMuted: (rel, repo, set) => resolver.pathIsMuted(rel, repo, set),

    // 会话日志修复
    previewSessionRepair: (rel) => sessionRepair.preview(rel),
    repairSessionLog: (rel) => sessionRepair.repair(rel),

    // 对齐
    alignToRemote: () => align.alignToRemote(),

    // 工作区
    workspaceRecords: () => host.workspaceRecords(),
    workspacePathOverrides: () => stores.workspacePathOverrides(),
    setWorkspacePathOverride: (id, p) => stores.setWorkspacePathOverride(id, p),
    resolveWorkspacePath: (ws, cfg) => resolveWsPath(ws, {
      override: stores.workspacePathOverrides()[ws.id],
      workspaceBase: cfg?.workspaceBase,
      home: userHome,
      exists: fs.exists,
    }),
    workspaceIgnoreFilePath: (realPath) => workspaces.ignoreFilePath(realPath),
    readWorkspaceIgnoreFile: (realPath) => workspaces.readIgnoreFile(realPath),
    writeWorkspaceIgnoreFile: (realPath, content) => workspaces.writeIgnoreFile(realPath, content),
    ensureWorkspaceIgnoreFile: (realPath, cfg) => workspaces.ensureIgnoreFile(realPath, cfg),
    workspaceIgnoreRules: (wsId, realPath) => workspaces.ignoreRules(wsId, realPath),

    // 给组合外层的调试用
    _ports: { git, fs, stores, host, reporter, zstd },
  };

  return engine;
}
