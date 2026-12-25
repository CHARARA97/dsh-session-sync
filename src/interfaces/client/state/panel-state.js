/**
 * 面板状态的**纯逻辑**（不 import react，可直接单测：tests/client/panel-state.test.mjs）。
 *
 * 这里只做两件事：
 *   1) 一个纯 reducer —— 状态是普通对象，变更走 panelSet(key, value)，
 *      value 可以是函数（等价于 React 的函数式 setState）；
 *   2) 派生数据的纯选择器 —— 过滤会话、目标工作区、条目过滤、计数、
 *      「一键全部设为」的选项计数。
 *
 * 组件层（state/panel.js）只负责把这两样接到 React 上。
 */
import { optionsFor, BULK_LABEL } from '../conflict-options.js';
import { ARCHIVE_FILTERS } from '../../../domain/outcomes.js';

/** 面板的全部状态字段与初值（showSidebar 由调用方从本机偏好注入） */
export function createInitialPanelState({ showSidebar = true } = {}) {
  return {
    status: null,
    sessions: [],
    workspaces: [],
    direction: 'push',
    scope: 'all',
    selected: [],
    includeWorkspace: false,
    showSidebar,
    query: '',
    entries: [],
    running: false,
    runSummary: null,
    /** 最近一次 git 传输进度快照（来自 run summary，不写日志） */
    transfer: null,
    pending: [],
    decisions: {},
    preview: null,
    cfMsg: '',
    repair: null,
    busyMsg: '',
    units: [],
    unitsTotal: 0,
    unitsReason: '',
    unitsReasonLabel: '',
    unitsError: '',
    unitFilter: 'todo',
    ignore: { sessions: [], workspaces: [], workspaceFiles: {} },
    wsIgnore: null,
    cfgForm: null,
    cfgMsg: '',
    showCfg: false,
    // 默认不显示 AI 派生的子代理会话（与 DSH 侧边栏的行为一致）
    showSubagents: false,
    // 已归档会话的显隐，三选一；默认「隐藏已归档」与 DSH 侧边栏一致
    archiveFilter: 'hide',
  };
}

/** 动作：设置一个字段（value 可以是 (prev) => next） */
export function panelSet(key, value) {
  return { type: 'set', key, value };
}

export function panelReducer(state, action) {
  if (!action || action.type !== 'set') return state;
  const { key, value } = action;
  if (!Object.prototype.hasOwnProperty.call(state, key)) {
    // 字段名写错就说出来：静默忽略会变成「界面不更新」这种最难查的 bug。
    throw new Error(`panelReducer: 未知字段 ${String(key)}`);
  }
  const next = typeof value === 'function' ? value(state[key]) : value;
  if (Object.is(next, state[key])) return state;
  return { ...state, [key]: next };
}

/* ================= 选择器（纯函数） ================= */

/** 归档三选一的选项：值与文案都取自登记表，客户端不自己起名 */
export function selectArchiveOptions() {
  return Object.entries(ARCHIVE_FILTERS).map(([value, spec]) => ({ value, label: spec.label }));
}

/** 按归档筛选规则判断一个会话是否可见 */
function keepByArchive(session, filter) {
  if (filter === 'only') return Boolean(session.archived);
  if (filter === 'all') return true;
  return !session.archived; // hide（默认）
}

/**
 * 会话搜索：标题 / 目录 / id。
 * 三个条件是**正交**的：归档筛选 → 子代理开关 → 搜索词；顺序不影响结果，
 * 但只在这一处组合 —— "哪些会话能出现在选择窗口里"只能有一个答案。
 */
export function selectFilteredSessions(state) {
  const filter = state.archiveFilter || 'hide';
  // 只看服务端下发的 isSubagent / archived，不在客户端比较枚举字符串
  let visible = state.sessions.filter((s) => keepByArchive(s, filter));
  if (!state.showSubagents) visible = visible.filter((s) => !s.isSubagent);
  const q = state.query.trim().toLowerCase();
  if (!q) return visible;
  return visible.filter((s) => (s.title || '').toLowerCase().includes(q)
    || (s.cwd || '').toLowerCase().includes(q)
    || (s.id || '').toLowerCase().includes(q));
}

/** 子代理会话总数（开关上的计数用；不受搜索与归档筛选影响） */
export function countSubagents(sessions) {
  return sessions.filter((s) => s.isSubagent).length;
}

/** 已归档会话总数（说明用；不受搜索与子代理开关影响） */
export function countArchived(sessions) {
  return sessions.filter((s) => s.archived).length;
}

/** 会话 → 工作区显示名（没有归属就是「未分组」） */
export function workspaceName(workspaces, id) {
  const w = workspaces.find((x) => x.id === id);
  return w ? w.title : (id ? id.slice(0, 8) : '未分组');
}

/** 本次操作涉及的工作区：全部会话 → 全部；单个会话 → 所选会话归属的工作区 */
export function selectTargetWorkspaces(state) {
  if (state.scope === 'all') return state.workspaces;
  const owner = new Map(state.sessions.map((s) => [s.id, s.workspaceId]));
  const wanted = new Set(state.selected.map((id) => owner.get(id)).filter(Boolean));
  return state.workspaces.filter((w) => wanted.has(w.id));
}

/** 条目状态表的过滤：默认只看「与远端不同」的（A1 已同步不显示） */
export function selectFilteredUnits(state) {
  return state.unitFilter === 'all' ? state.units : state.units.filter((u) => u.state !== 'A1');
}

export function selectCounts(state) {
  const decisionCount = state.units.filter((u) => u.needsDecision).length;
  const diffCount = state.units.filter((u) => u.state !== 'A1' && u.state !== 'IGNORED').length;
  const conflictCount = state.pending.reduce((a, p) => a + p.conflicts.length, 0);
  const chosenCount = state.pending.reduce((a, p) => a + p.conflicts.filter((c) => state.decisions[c.id]).length, 0);
  return { decisionCount, diffCount, conflictCount, chosenCount };
}

/**
 * 「一键全部设为 X」：只统计真正支持该选项的冲突（删除类只支持 delete/keep，
 * 内容类只支持 local/remote/both），所以按钮上的数字就是准确的影响面。
 */
export function selectBulkChoices(state) {
  const counts = new Map();
  for (const p of state.pending) {
    for (const c of p.conflicts) {
      for (const o of optionsFor(c)) counts.set(o.value, (counts.get(o.value) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .filter(([, n]) => n > 0)
    .map(([value, n]) => ({ value, n, label: BULK_LABEL[value] || value }));
}

/** 上次操作的 result（可能为空） */
export function selectRunResult(state) {
  return (state.runSummary && state.runSummary.result) || null;
}

/** 过程日志标题后缀 */
export function selectProgressLabel(state) {
  return `过程${state.running ? '（进行中）' : state.entries.length ? '' : '（未执行）'}`;
}
