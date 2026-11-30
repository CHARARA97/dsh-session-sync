/**
 * `storages/workspace.json`（工作区登记表）的三方结构化合并。
 *
 * 为什么不能当普通文本合并：这份文件是"哪个会话属于哪个工作区"的**唯一事实来源**，
 * 而 DSH 没有任何"把已存在会话挂回工作区"的入口（`attachSession()` 只在创建会话时
 * 被调用）。两边各自新建过会话时，`sessionIds` 数组必然落在同一处、产生文本冲突；
 * 一旦按"两边都留"处理（保留本机 + 远端另存为 `.remote-<时间>`），远端那份登记
 * 就等于被丢弃 —— 会话在新机上落到「未分组」，且界面上无从补救。
 *
 * 所以这类文件必须按**语义**合并：集合取三方并集语义，标量按"谁改过用谁"。
 */

/**
 * 集合元素的三方合并。
 *
 * 对单个 id 而言只有"在/不在"两种值，所以规则可以精确化：
 *   - 两侧一致 → 采用该值；
 *   - 不一致 → 采用**改动过的那一侧**（另一侧没动，不该被它拉回去）。
 *
 * @returns {boolean} 是否保留该 id
 */
function keepId(inBase, inOurs, inTheirs) {
  if (inOurs === inTheirs) return inOurs;
  return inOurs === inBase ? inTheirs : inOurs;
}

/**
 * 合并一个 id 集合，并保持稳定顺序：base 顺序 → 本机新增 → 远端新增。
 * @param {string[]} base
 * @param {string[]} ours
 * @param {string[]} theirs
 * @returns {string[]}
 */
function mergeIdSet(base, ours, theirs) {
  const b = new Set(Array.isArray(base) ? base : []);
  const o = new Set(Array.isArray(ours) ? ours : []);
  const t = new Set(Array.isArray(theirs) ? theirs : []);
  const out = [];
  const seen = new Set();
  const push = (id) => {
    if (typeof id !== 'string' || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  for (const id of b) if (keepId(true, o.has(id), t.has(id))) push(id);
  for (const id of o) if (!b.has(id) && keepId(false, true, t.has(id))) push(id);
  for (const id of t) if (!b.has(id) && !o.has(id) && keepId(false, false, true)) push(id);
  return out;
}

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** 标量/数组：两侧一致取值；只有一侧改动时取改动侧；否则本机优先。 */
function mergeScalar(base, ours, theirs) {
  if (JSON.stringify(ours) === JSON.stringify(theirs)) return ours;
  if (JSON.stringify(ours) === JSON.stringify(base)) return theirs;
  return ours;
}

/** 键并集：base 顺序 → 本机新增 → 远端新增。 */
function mergeObject(base, ours, theirs, path = '') {
  const b = isPlainObject(base) ? base : {};
  const o = isPlainObject(ours) ? ours : {};
  const t = isPlainObject(theirs) ? theirs : {};
  const keys = [];
  const seen = new Set();
  for (const k of [...Object.keys(b), ...Object.keys(o), ...Object.keys(t)]) {
    if (seen.has(k)) continue;
    seen.add(k);
    keys.push(k);
  }
  const out = {};
  for (const k of keys) {
    const childPath = path ? `${path}.${k}` : k;
    // 只有一侧存在的键：采用存在的那一侧（避免把对侧的删除又补回来）
    if (!(k in b) && !(k in o)) { out[k] = t[k]; continue; }
    if (!(k in b) && !(k in t)) { out[k] = o[k]; continue; }
    if (!(k in o) && !(k in t)) continue;
    out[k] = mergeNode(b[k], o[k], t[k], childPath);
  }
  return out;
}

/** 集合语义的已知字段（相对 `workspace.json` 的路径）。 */
const ID_SET_PATHS = new Set([
  'global.workspaceIds',
  'global.archivedSessionIds',
  'global.pinnedSessionIds',
]);

/**
 * 合并一个节点：已知 id 集合走三方集合合并，对象递归，其余按标量规则。
 * @param {unknown} base
 * @param {unknown} ours
 * @param {unknown} theirs
 * @param {string} path
 */
function mergeNode(base, ours, theirs, path) {
  if (ID_SET_PATHS.has(path) || /^tables\.workspaces\.[^.]+\.sessionIds$/.test(path)) {
    return mergeIdSet(
      Array.isArray(base) ? base : [],
      Array.isArray(ours) ? ours : [],
      Array.isArray(theirs) ? theirs : [],
    );
  }
  if (isPlainObject(ours) || isPlainObject(theirs) || isPlainObject(base)) {
    return mergeObject(base, ours, theirs, path);
  }
  return mergeScalar(base, ours, theirs);
}

/**
 * 三方合并 `storages/workspace.json`。
 *
 * 任一侧不是合法 JSON 对象时**不下结论**：返回 `ok:false`，由上层退回通用合并
 * （宁可让人裁决，也不能把一份坏文件"合并"成看起来正常的半成品）。
 *
 * @param {string} baseText 共同祖先的文本（可能为空：无共同历史）
 * @param {string} oursText 本机文本
 * @param {string} theirsText 远端文本
 * @returns {{ok:true, text:string, changes:object}|{ok:false, reason:string}}
 */
export function mergeWorkspaceRegistry(baseText, oursText, theirsText) {
  const parse = (text, label) => {
    if (typeof text !== 'string' || !text.trim()) return { ok: true, value: {} };
    let value;
    try { value = JSON.parse(text); } catch { return { ok: false, reason: `${label} 不是合法 JSON` }; }
    if (!isPlainObject(value)) return { ok: false, reason: `${label} 不是 JSON 对象` };
    return { ok: true, value };
  };

  const b = parse(baseText, '共同祖先');
  const o = parse(oursText, '本机版本');
  const t = parse(theirsText, '远端版本');
  if (!b.ok || !o.ok || !t.ok) {
    return { ok: false, reason: `工作区登记表无法结构化合并：${(b.ok ? o.ok ? t : o : b).reason}` };
  }

  const merged = mergeNode(b.value, o.value, t.value, '');
  const text = `${JSON.stringify(merged, null, 2)}\n`;

  // 防御：合并结果必须是可解析的 JSON 对象，否则绝不写回
  try {
    const back = JSON.parse(text);
    if (!isPlainObject(back)) return { ok: false, reason: '合并结果不是 JSON 对象' };
  } catch {
    return { ok: false, reason: '合并结果无法重新解析' };
  }

  const count = (v) => (isPlainObject(v) ? Object.keys(v).length : 0);
  const sessions = (v) => {
    const ws = v?.tables?.workspaces;
    if (!isPlainObject(ws)) return 0;
    return Object.values(ws).reduce((n, w) => n + (Array.isArray(w?.sessionIds) ? w.sessionIds.length : 0), 0);
  };
  return {
    ok: true,
    text,
    changes: {
      workspaces: count(o.value?.tables?.workspaces) - count(b.value?.tables?.workspaces),
      sessions: sessions(merged) - Math.max(sessions(o.value), sessions(t.value)),
    },
  };
}
