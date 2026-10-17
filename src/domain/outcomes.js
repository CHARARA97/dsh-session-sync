/**
 * 运行结果登记表 —— 尤其是**工作区同步的结果**。
 *
 * 以前每个工作区用例各拼一套布尔字段：
 *   `pushed: true` / `pulled: 'ff'` / `upToDate: true` / `skipped: 'no-remote'` /
 *   `ignored: true` / `empty: true` / `error: '…'`
 * 而且 `pulled` 有时是布尔、有时是"用哪种方式取回的"字符串，`summarize()` 只认得
 * 其中两个 —— 于是"3 个工作区有冲突待裁决"这种话根本说不出来。
 *
 * 现在统一成一个 `outcome` 字段，取值来自这张表；`mode` / `reason` 之类的细节
 * 放到相邻字段里。`summarize()` 与界面都按级别（ok / skip / warn / error）统计。
 */

/**
 * @typedef {object} OutcomeSpec
 * @property {string} code    永久代号，日志与报障都用它
 * @property {'ok'|'skip'|'warn'|'error'} level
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
  return Object.hasOwn(WORKSPACE_OUTCOMES, String(outcome ?? ''));
}

export function outcomeLabel(outcome) {
  return WORKSPACE_OUTCOMES[outcome]?.label ?? String(outcome ?? '');
}

export function outcomeCode(outcome) {
  return WORKSPACE_OUTCOMES[outcome]?.code ?? null;
}

/** 这个结果算是成功、可忽略、需要人看一眼，还是失败 */
export function outcomeLevel(outcome) {
  return WORKSPACE_OUTCOMES[outcome]?.level ?? 'error';
}

/**
 * 工作区失败的**原因代号**。
 *
 * 这些以前是 `error: 'no-path'` / `'merge'` 这样的裸 token，`summarize()` 直接把它们
 * 拼进给用户看的一句话里 —— 于是界面上出现「工作区「x」（no-path）」。
 * 现在每个代号有中文说法；自由文本（例如影子仓库初始化失败的完整报错）原样透传。
 */
export const WORKSPACE_ERROR_KINDS = Object.freeze({
  'no-path': { code: 'WE-01', label: '本机没有可用的目录' },
  mkdir: { code: 'WE-02', label: '无法创建目录' },
  conflict: { code: 'WE-03', label: '有冲突待裁决' },
  merge: { code: 'WE-04', label: '合并失败' },
});

/** 失败原因 → 给人看的一句话；未登记的（通常是完整报错文本）原样返回 */
export function errorLabel(err) {
  const key = String(err ?? '');
  return WORKSPACE_ERROR_KINDS[key]?.label ?? key;
}

/**
 * 统计一组工作区结果。
 * @param {Array<{outcome?:string, error?:string}>} list
 * @returns {{total:number, ok:number, skip:number, warn:number, error:number,
 *            byOutcome:Record<string,number>, failed:Array<object>}}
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

/**
 * 一次操作（push / pull）的整体结果：主数据 + 工作区。
 * 给 `summarize()` 用，也给测试用 —— 判定"这次算不算失败"只有这一处。
 */
export function operationOk(result) {
  if (!result) return false;
  if (result.hardError) return false;
  const tally = tallyOutcomes(result.workspaces || []);
  if (tally.error) return false;
  return !result.error;
}
