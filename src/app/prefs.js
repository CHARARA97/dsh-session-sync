/**
 * 本机同步偏好（忽略清单 / 已记住的裁决 / 未裁决路径）的读取与判定。
 *
 * 单独一层的原因：push、pull、裁决、状态视图都要问同样的三个问题
 * ——"这个路径静音了吗""这个删除问过了吗""哪些路径还等裁决"。
 *
 * 本模块只做**读 stores + 把数据喂给 domain**，判定本身在 `domain/ignore.js`
 * 的 `isMutedPath`（唯一实现）。这里不再保留第二份匹配逻辑。
 */
import { isMutedPath } from '../domain/ignore.js';

/** 本仓库里所有「还没裁决」的路径（未决冲突必须先保护住，不能被自动覆盖） */
export function pendingPathSet(stores, repo) {
  const set = new Set();
  for (const p of stores.listPending()) {
    for (const c of p.conflicts || []) if (c.repo === repo) set.add(c.path);
  }
  return set;
}

/**
 * 本机决定「这个路径不参与本次操作」—— **薄适配**：
 * 读 stores，把集合交给 `domain/ignore.js` 的 `isMutedPath`，判定只有那一份。
 *
 * 两类原因（都由 isMutedPath 表达）：
 *  - 该路径上有尚未裁决的冲突（两边都改过的，不能自动选边）
 *  - 会话在忽略清单里（含它的投影缓存）
 */
export function pathIsMuted(stores, rel, repo, pendingSet = null) {
  const ignore = stores.loadIgnore();
  return isMutedPath(rel, {
    ignoredSessions: ignore.sessions,
    pendingPaths: pendingSet || pendingPathSet(stores, repo),
  });
}

/** 整个工作区被忽略 → 不推也不拉 */
export function isWorkspaceIgnored(stores, id) {
  return stores.loadIgnore().workspaces.includes(String(id));
}

/** 已记住的裁决：`repo:path` → { choice, at } */
export function unitDecision(stores, key) {
  const d = stores.loadIgnore().decisions[key];
  return d && typeof d.choice === 'string' ? d : null;
}

/** 记住/清除一个单元的裁决；返回写入的 choice（或 null） */
export function setUnitDecision(stores, key, choice) {
  const decisions = { ...stores.loadIgnore().decisions };
  if (choice) decisions[key] = { choice, at: Date.now() };
  else delete decisions[key];
  stores.writeIgnore({ decisions });
  return choice || null;
}

/** 裁决记忆 → Map（plan.js 的 snapshot.decisions 形状） */
export function decisionMap(stores) {
  const out = new Map();
  for (const [k, v] of Object.entries(stores.loadIgnore().decisions || {})) {
    if (v && typeof v.choice === 'string') out.set(k, v);
  }
  return out;
}
