/**
 * 状态与结果登记表 —— 同步域里"这是个什么状态 / 什么结果"的唯一目录。
 *
 * 为什么单独一个文件：`cases.js` 管的是**冲突情形**（一个冲突该怎么裁决），
 * 这里管的是**状态与结果**（一次操作 / 一个文件 / 一次写入处于什么状态）。
 * 两者都会显示给用户，都需要稳定代号便于溯源，但生命周期不同。
 *
 * 约定（由 tests/unit/outcomes.test.mjs 强制）：
 *   1. 每个族都是 `{ 值: { code, label } }` 结构，**没有裸字符串族**；
 *   2. 代号在本文件内唯一，形如 `<前缀>-NN`；
 *   3. 凡是会显示给用户的状态，中文文案只在这里写一次 ——
 *      服务端算好随载荷下发（`stateLabel` / `reasonLabel`），客户端只渲染不解释。
 */

/* ================= 通用查询 ================= */

/** 取一条登记（未知返回 null） */
function specOf(registry, key) {
  return Object.prototype.hasOwnProperty.call(registry, String(key)) ? registry[String(key)] : null;
}

/** 中文文案；未知值原样返回（绝不吞掉信息） */
export function labelOf(registry, key) {
  return specOf(registry, key)?.label ?? String(key ?? '');
}

/** 稳定代号；未知返回 null */
export function codeOf(registry, key) {
  return specOf(registry, key)?.code ?? null;
}

/* ================= 一次操作的结果（工作区粒度） ================= */

/**
 * @typedef {object} OutcomeSpec
 * @property {string} code    永久代号，日志与报障都用它
 * @property {'ok'|'skip'|'warn'|'error'} [level]
 * @property {string} label   给人看的一句话
 */

/** @type {Record<string, OutcomeSpec>} */
export const WORKSPACE_OUTCOMES = Object.freeze({
  pushed: { code: 'WS-01', level: 'ok', label: '已推送' },
  pulled: { code: 'WS-02', level: 'ok', label: '已取回' },
  upToDate: { code: 'WS-03', level: 'ok', label: '已是最新' },
  empty: { code: 'WS-04', level: 'ok', label: '没有可同步的改动' },
  ignored: { code: 'WS-05', level: 'skip', label: '已忽略' },
  skipped: { code: 'WS-06', level: 'skip', label: '已跳过' },
  held: { code: 'WS-07', level: 'warn', label: '有待裁决冲突' },
  error: { code: 'WS-08', level: 'error', label: '失败' },
});

export const WORKSPACE_OUTCOME_VALUES = Object.freeze(Object.keys(WORKSPACE_OUTCOMES));

export function isKnownOutcome(outcome) {
  return specOf(WORKSPACE_OUTCOMES, outcome) !== null;
}

export function outcomeLabel(outcome) {
  return labelOf(WORKSPACE_OUTCOMES, outcome);
}

export function outcomeCode(outcome) {
  return codeOf(WORKSPACE_OUTCOMES, outcome);
}

/** 这个结果算是成功、可忽略、需要人看一眼，还是失败 */
export function outcomeLevel(outcome) {
  return specOf(WORKSPACE_OUTCOMES, outcome)?.level ?? 'error';
}

/**
 * 工作区失败的**原因代号**（与 outcome 分开：那是"结果类别"，这是"为什么失败"）。
 */
export const WORKSPACE_ERROR_KINDS = Object.freeze({
  'no-path': { code: 'WE-01', label: '本机没有可用的目录' },
  mkdir: { code: 'WE-02', label: '无法创建目录' },
  conflict: { code: 'WE-03', label: '有冲突待裁决' },
  merge: { code: 'WE-04', label: '合并失败' },
});

/** 失败原因 → 给人看的一句话；未登记的（通常是完整报错文本）原样返回 */
export function errorLabel(err) {
  return labelOf(WORKSPACE_ERROR_KINDS, err);
}

/**
 * 工作区结果的统计结果。
 *
 * 加类型不是为了 IDE 好看：曾经有代码写成 `tally.res.error`（这里没有 res 字段），
 * 结果卡一渲染就抛 TypeError，整块面板变空白。字段名写错必须能被静态检查抓住。
 *
 * @typedef {object} Tally
 * @property {number} total    工作区总数
 * @property {number} ok       成功（level = ok）
 * @property {number} skip     跳过（level = skip）
 * @property {number} warn     需人工看一眼（level = warn）
 * @property {number} error    失败（level = error）
 * @property {Record<string, number>} byOutcome  各 outcome 的计数
 * @property {Array<object>} failed             失败的条目本身
 */

/**
 * 统计一组工作区结果。
 * @param {Array<{outcome?:string, error?:string}>} list
 * @returns {Tally}
 */
export function tallyOutcomes(list = []) {
  const tally = { total: list.length, ok: 0, skip: 0, warn: 0, error: 0, byOutcome: {}, failed: [] };
  for (const item of list) {
    // 未声明 outcome 但带 error 的，一律按失败算（防御：宁可多报失败，不可漏报）
    const outcome = item?.outcome || (item?.error ? 'error' : 'upToDate');
    const level = outcomeLevel(outcome);
    tally[level] += 1;
    tally.byOutcome[outcome] = (tally.byOutcome[outcome] || 0) + 1;
    if (level === 'error') tally.failed.push(item);
  }
  return tally;
}

/** 一次操作（push / pull）的整体结果：主数据 + 工作区一起看。唯一判定处。 */
export function operationOk(result) {
  if (!result) return false;
  if (result.hardError) return false;
  if (tallyOutcomes(result.workspaces || []).error) return false;
  return !result.error;
}

/* ================= 仓库 / 历史状态 ================= */

/**
 * 仓库层面的状态（`readSnapshot` 与各用例的 early return）。
 * 会显示给用户（「条目状态」表的空态说明），所以文案在这里。
 */
export const REPO_STATES = Object.freeze({
  'no-remote': { code: 'RS-01', label: '远端尚无可用分支' },
  'no-local': { code: 'RS-02', label: '本机尚无提交' },
  unrelated: { code: 'RS-03', label: '本机与远端无共同历史' },
  empty: { code: 'RS-04', label: '本次范围内无改动' },
  uptodate: { code: 'RS-05', label: '本机与远端一致' },
});

/* ================= 会话来源 ================= */

/**
 * 会话由谁发起。判据见 `domain/session-origin.js`（唯一判据点）。
 * 只有两态：用户主动 fork 出来的对话仍属「用户会话」——它是用户发起的分支，
 * 不是 AI 派生的子代理。
 */
export const SESSION_ORIGINS = Object.freeze({
  user: { code: 'OR-01', label: '用户会话' },
  subagent: { code: 'OR-02', label: '子代理会话' },
});

/* ================= 已归档会话的视图筛选 ================= */

/**
 * 「单个会话」选择窗口对已归档会话的显隐，三选一。
 * 与 DSH 侧边栏的视图选项逐项对应（官方默认就是「隐藏已归档」）。
 * 归档状态本身是**共享数据**（随主数据同步），而"是否显示"是本机偏好。
 */
export const ARCHIVE_FILTERS = Object.freeze({
  hide: { code: 'AR-01', label: '隐藏已归档' },
  all: { code: 'AR-02', label: '全部对话' },
  only: { code: 'AR-03', label: '仅显示已归档' },
});

/* ================= 会话概览状态 ================= */

/**
 * 「某个会话相对远端」的概览状态（`status().sessions[].state`）。
 * 服务端随每个会话下发 `stateLabel`，客户端不再自己映射。
 */
export const SESSION_STATES = Object.freeze({
  same: { code: 'SS-01', label: '一致' },
  differs: { code: 'SS-02', label: '与远端不同' },
  'remote-only': { code: 'SS-03', label: '仅远端' },
  'local-only': { code: 'SS-04', label: '仅本机' },
});

/* ================= 会话日志：校验 / 写入 / 合并 ================= */

/** 日志校验问题（修复预览里会显示这几句话） */
export const VALIDATION_PROBLEMS = Object.freeze({
  empty: { code: 'VP-01', label: '日志为空，或仅余表头' },
  'missing-seq': { code: 'VP-02', label: '该行缺少 seq' },
  gap: { code: 'VP-03', label: 'seq 跳号' },
  rewind: { code: 'VP-04', label: 'seq 倒退（重复旧行）' },
  unreadable: { code: 'VP-05', label: '日志无法解析' },
});

/** 写前分类 / 写后复核的结果 */
export const SESSION_WRITE_MODES = Object.freeze({
  same: { code: 'SW-01', label: '内容相同，无需写入' },
  write: { code: 'SW-02', label: '可以写入' },
  'keep-disk': { code: 'SW-03', label: '磁盘版本更新，保留磁盘版本' },
  conflict: { code: 'SW-04', label: '无法安全拼接' },
});

/** 严格的"纯追加"合并结果 */
export const MERGE_OUTCOMES = Object.freeze({
  equal: { code: 'MO-01', label: '两版完全相同' },
  ours: { code: 'MO-02', label: '本机是远端的超集' },
  theirs: { code: 'MO-03', label: '远端是本机的超集' },
  divergent: { code: 'MO-04', label: '双方各自新增，无法拼接' },
  'header-mismatch': { code: 'MO-05', label: '表头不一致' },
  unreadable: { code: 'MO-06', label: '日志无法解析' },
});

/** 写后复核的拒绝原因 */
export const WRITE_VERIFY_RESULTS = Object.freeze({
  shorter: { code: 'WV-01', label: '将比写入前更短' },
  invalid: { code: 'WV-02', label: '写后不再合法' },
  unreadable: { code: 'WV-03', label: '写后无法解析' },
});

/* ================= 其它：单元类型 / 取回方式 / 方向 ================= */

/** 单元类型 */
export const UNIT_KINDS = Object.freeze({
  'session-log': { code: 'UK-01', label: '会话日志' },
  cache: { code: 'UK-02', label: '派生缓存' },
  text: { code: 'UK-03', label: '文本' },
  binary: { code: 'UK-04', label: '二进制' },
});

/** 工作区取回的方式（`outcome: 'pulled'` 的 `mode`） */
export const WORKSPACE_PULL_MODES = Object.freeze({
  ff: { code: 'WP-01', label: '快进' },
  merge: { code: 'WP-02', label: '合并' },
  reset: { code: 'WP-03', label: '重置到远端' },
});

/** 内容合并写回的方式（`result.merged[].mode`） */
export const CONTENT_MERGE_MODES = Object.freeze({
  append: { code: 'CM-01', label: '纯追加拼接' },
});

/** 一次操作的范围（`resolveMainPaths` 的 `mode`） */
export const SCOPE_MODES = Object.freeze({
  all: { code: 'SL-01', label: '全部会话' },
  session: { code: 'SL-02', label: '单个会话' },
});

/** 强制覆盖的方向 */
export const FORCE_MODES = Object.freeze({
  pull: { code: 'FM-01', label: '以远端覆盖本机' },
  push: { code: 'FM-02', label: '以本机覆盖远端' },
});

/** 对齐（纯快进）的结果 */
export const ALIGN_OUTCOMES = Object.freeze({
  upToDate: { code: 'AL-01', label: '本机已包含远端全部内容' },
  aligned: { code: 'AL-02', label: '已快进至远端' },
});

/** 裁决过程中可能出现的错误（每处 push 都带代号，便于从界面文字直达产生点） */
export const RESOLVE_ERRORS = Object.freeze({
  'no-side-impl': { code: 'RE-01', label: '该情形在当前方向尚未实现' },
  'import-session-failed': { code: 'RE-02', label: '无法将远端会话导入为新会话' },
  'no-theirs-copy': { code: 'RE-03', label: '没有留存远端版本，无法「两版均保留」' },
  'commit-failed': { code: 'RE-04', label: '提交裁决结果失败' },
  'resolve-failed': { code: 'RE-05', label: '裁决过程中出错' },
  'deliverer-missing': { code: 'RE-06', label: '无可用交付器，无法将「本机优先」交付至远端' },
  'redeliver-failed': { code: 'RE-07', label: '重新交付失败' },
  'still-held': { code: 'RE-08', label: '重新交付时仍有单元无法自动处理' },
  'workspace-missing': { code: 'RE-09', label: '工作区已不在登记表中' },
  'workspace-no-path': { code: 'RE-10', label: '工作区在本机无可用路径' },
  'workspace-sync-missing': { code: 'RE-11', label: '工作区同步尚未接入' },
  'workspace-mirror-failed': { code: 'RE-12', label: '工作区影子仓库不可用' },
  'invalid-choice': { code: 'RE-13', label: '裁决与情形不匹配' },
  'unknown-case': { code: 'RE-14', label: '冲突情形未登记' },
});

/** 裁决的结果 */
export const RESOLVE_OUTCOMES = Object.freeze({
  applied: { code: 'RV-01', label: '已按裁决处理' },
  'needs-choice': { code: 'RV-02', label: '尚未选择任何一项' },
});

/* ================= 运行来源 ================= */

/** 一次操作的发起来源（`RunState.reason`），不是冲突情形 */
export const RUN_SOURCES = Object.freeze({
  web: { code: 'SR-01', label: '界面' },
  'agent-tool': { code: 'SR-02', label: 'agent 工具' },
  'resolve-conflicts': { code: 'SR-03', label: '冲突裁决' },
  test: { code: 'SR-04', label: '测试' },
});

/**
 * 所有**状态/结果**族：族名 → 该族的值集合。
 * `cases.js` 的 `familiesOf()` 把它与冲突情形合并成完整索引。
 */
export const OUTCOME_FAMILIES = Object.freeze({
  repoState: Object.keys(REPO_STATES),
  sessionOrigin: Object.keys(SESSION_ORIGINS),
  archiveFilter: Object.keys(ARCHIVE_FILTERS),
  sessionState: Object.keys(SESSION_STATES),
  validationProblem: Object.keys(VALIDATION_PROBLEMS),
  sessionWrite: Object.keys(SESSION_WRITE_MODES),
  mergeOutcome: Object.keys(MERGE_OUTCOMES),
  writeVerify: Object.keys(WRITE_VERIFY_RESULTS),
  unitKind: Object.keys(UNIT_KINDS),
  workspaceOutcome: Object.keys(WORKSPACE_OUTCOMES),
  workspaceError: Object.keys(WORKSPACE_ERROR_KINDS),
  workspacePullMode: Object.keys(WORKSPACE_PULL_MODES),
  contentMergeMode: Object.keys(CONTENT_MERGE_MODES),
  scopeMode: Object.keys(SCOPE_MODES),
  forceMode: Object.keys(FORCE_MODES),
  alignOutcome: Object.keys(ALIGN_OUTCOMES),
  resolveOutcome: Object.keys(RESOLVE_OUTCOMES),
  resolveError: Object.keys(RESOLVE_ERRORS),
  runSource: Object.keys(RUN_SOURCES),
});
