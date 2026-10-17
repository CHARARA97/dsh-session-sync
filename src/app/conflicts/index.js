/**
 * 冲突暂存与裁决（app 层）—— 组合根。
 *
 * 这一层只做两件事：
 *  1. **暂存**：把 domain 计划里 `holds` 的远端版本单独落盘（`recordConflict` /
 *     `recordHeldUnits`），本机文件一个字节都不动；
 *  2. **裁决**：把用户的选择翻译成「重跑同一个计划」的输入 ——
 *     `decisions`（Map<`repo:path`, {choice}>，删除类的记忆）与
 *     `forced`（Map<path, 'ours'|'delete'>，本轮显式选择），
 *     然后交给 `deliverer` 重新构造交付提交并推送。
 *
 * **不变量：判定表只有 `domain/merge-policy.js` 一份。** 这里绝不手写
 * "A9 该删除 / A11 该保留"这类规则；选择只是往计划里喂输入。
 * 同理，交付提交与推送一律复用 `deliverer`，这里不再写第二份。
 *
 * 本层不直接 IO：读盘/写盘走 FsPort，git 走 GitPort。
 *
 * 文件分工（"该放哪里"一眼可见）：
 *   store.js          登记冲突与留档（含"两版均保留"用到的落盘辅助）
 *   resolve.js        分派：按哪一侧、哪个仓库决定交给谁
 *   pull-side.js      取回侧：在 MERGE_HEAD 上按选择物化
 *   delivery-side.js  推送侧：翻译成 forced/decisions 后重跑交付
 *   force.js          显式强制覆盖单个单元
 *   index.js（本文件） 只做装配与薄转发，**导出面与拆分前完全一致**
 *
 * 规范来源：旧实现 `dsh-chat-sync/lib/engine.js` 的 617–708（暂存）、
 * 1453–1475（登记 holds）、1214–1250（静音与裁决记忆）、2354–2423（分派）、
 * 2423–2594（取回侧物化）、2594–2616（登记新会话）、2616–2735（推送侧）、
 * 2775–2833（强制覆盖）。
 */
import { randomUUID } from 'node:crypto';
import { resolveWorkspacePath as domainResolveWorkspacePath } from '../../domain/paths.js';
import {
  pendingPathSet as prefsPendingPathSet,
  pathIsMuted as prefsPathIsMuted,
  unitDecision as prefsUnitDecision,
  setUnitDecision as prefsSetUnitDecision,
  decisionMap as prefsDecisionMap,
} from '../prefs.js';
import { createConflictStore } from './store.js';
import { createResolveDispatch } from './resolve.js';
import { createPullSide } from './pull-side.js';
import { createDeliverySide } from './delivery-side.js';
import { createForce } from './force.js';

/** 与 reporter-port 同形的最小日志。只在调用方没注入 reporter 时兜底。 */
function createFallbackLog() {
  const entries = [];
  let next = 1;
  const push = (level, stage, text, extra) => {
    const entry = { n: next++, t: Date.now(), level, stage, text: String(text) };
    if (extra && typeof extra === 'object') entry.extra = extra;
    entries.push(entry);
    return entry;
  };
  return {
    get next() { return next; },
    push,
    info: (s, t, x) => push('info', s, t, x),
    step: (s, t, x) => push('step', s, t, x),
    warn: (s, t, x) => push('warn', s, t, x),
    error: (s, t, x) => push('error', s, t, x),
    done: (s, t, x) => push('done', s, t, x),
    since: (n) => entries.filter((e) => e.n > (Number(n) || 0)),
    last: () => entries[entries.length - 1] || null,
    all: () => entries.slice(),
  };
}

/**
 * @param {{git:object, fs:object, stores:object, host:object, home:string, userHome?:string,
 *          zstd:object, deliverer:object, repoSetup?:object, cfgProvider?:Function|object,
 *          recordRepairHint?:Function|null,
 *          reporter?:object|null, workspaceSync?:Function|object|null}} deps
 *   `reporter`/`recordRepairHint` 是可选注入：前者给过程日志（缺省用最小兜底实现），
 *   后者在登记到「会话日志已损坏」类冲突时被调用一次（用于提示「预览修复」）。
 */
export function createResolver({
  git, fs, stores, host, home, userHome, zstd, deliverer, repoSetup,
  cfgProvider, recordRepairHint = null, reporter = null, workspaceSync = null,
}) {
  if (!git) throw new Error('resolve 需要 GitPort');
  if (!fs) throw new Error('resolve 需要 FsPort');
  if (!stores) throw new Error('resolve 需要 StoresPort');

  /** ctx.git / buildDeliveryCommit 需要的是裸函数，不是端口对象 */
  const gf = (args, opts) => git.run(args, opts);
  const resolveWsPath = domainResolveWorkspacePath;
  const newLog = () => (reporter && typeof reporter.createLog === 'function'
    ? reporter.createLog()
    : createFallbackLog());
  const currentCfg = () => {
    if (typeof cfgProvider === 'function') return cfgProvider() || {};
    if (cfgProvider && typeof cfgProvider === 'object') return cfgProvider;
    return stores.loadConfig();
  };
  const branchOf = (repo, cfg) => {
    const r = String(repo || 'main');
    if (r.startsWith('ws:')) return `${cfg.workspaceBranchPrefix || 'ws'}/${r.slice(3)}`;
    return cfg.branch || 'main';
  };
  const newSessionId = () => 'session-' + randomUUID();

  /* ================= 静音与裁决记忆（薄转发，单一实现在 prefs.js） ================= */

  const pendingPathSet = (repo) => prefsPendingPathSet(stores, repo);
  const pathIsMuted = (rel, repo, pendingSet = null) => prefsPathIsMuted(stores, rel, repo, pendingSet);
  const unitDecision = (key) => prefsUnitDecision(stores, key);
  const setUnitDecision = (key, choice) => prefsSetUnitDecision(stores, key, choice);
  const decisionMap = () => prefsDecisionMap(stores);

  const prefs = { pendingPathSet, pathIsMuted, unitDecision, setUnitDecision, decisionMap };

  /* ================= fetch（裁决前必须先把远端读新） ================= */

  /** 裁决前必须先把远端读新。实现只有一处：repo-setup.js 的 fetchMain。 */
  async function fetchRemote(log) {
    if (!repoSetup?.fetchMain) throw new Error('createResolver 需要注入 repoSetup');
    return repoSetup.fetchMain(log, currentCfg());
  }

  /* ================= 装配各子模块 ================= */

  const conflictStore = createConflictStore({
    git, fs, stores, host, home, zstd, recordRepairHint,
  });

  const pullSide = createPullSide({
    git, fs, home, repoSetup, branchOf, newSessionId, conflictStore, prefs,
  });

  const deliverySide = createDeliverySide({
    git, fs, stores, home, deliverer, gf, newSessionId,
    fetchRemote, pathIsMuted, conflictStore, prefs,
  });

  const force = createForce({
    git, fs, stores, home, deliverer, gf, currentCfg, newLog,
    fetchRemote, pathIsMuted, conflictStore, prefs,
  });

  const dispatch = createResolveDispatch({
    stores, host, fs, userHome, workspaceSync, resolveWsPath, newLog, currentCfg,
    resolveInRepo: pullSide.resolveInRepo,
    resolveDeliveryUnits: deliverySide.resolveDeliveryUnits,
  });

  return {
    // 静音 / 记忆：全部转发到 prefs.js（单一实现）
    pendingPathSet,
    pathIsMuted,
    unitDecision,
    setUnitDecision,
    decisionMap,
    // 暂存
    describeConflictPath: conflictStore.describeConflictPath,
    recordConflict: conflictStore.recordConflict,
    recordHeldUnits: conflictStore.recordHeldUnits,
    // 裁决
    resolveConflicts: dispatch.resolveConflicts,
    forceUnit: force.forceUnit,
  };
}
