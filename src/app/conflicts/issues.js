/**
 * 裁决过程中的"问题条目"——统一结构 `{ code, path, message }`。
 *
 * 以前 `result.errors` 是一个自由文本数组，每条句子自带路径前缀，用户报
 * "某个路径：xxx" 时只能 grep 中文，没法按代号定位。现在每条都带
 * `RE-xx` 代号（登记在 `domain/outcomes.js` 的 `RESOLVE_ERRORS`）。
 */
import { RESOLVE_ERRORS } from '../../domain/outcomes.js';

/**
 * 追加一条问题。
 * @param {object} result `{errors: []}`
 * @param {keyof typeof RESOLVE_ERRORS} code
 * @param {{path?: string|null, detail?: string}} [extra] 具体路径与补充说明
 */
export function pushIssue(result, code, extra = {}) {
  const spec = RESOLVE_ERRORS[code];
  const base = spec ? spec.label : String(code);
  const detail = extra.detail ? `（${extra.detail}）` : '';
  result.errors.push({
    code: spec ? spec.code : null,
    reason: code,
    path: extra.path ?? null,
    message: base + detail,
  });
}

/** 把问题条目拼成给人看的话（写进 `result.error`），默认用「；」串起来 */
export function formatIssues(list = [], separator = '；') {
  return list
    .map((i) => (i?.path ? `${i.path}: ${i.message}` : String(i?.message ?? i)))
    .join(separator);
}
