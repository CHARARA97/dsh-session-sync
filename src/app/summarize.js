/**
 * 一次操作结果 → 一句话（界面与 agent 工具共用）。
 *
 * 以前这里只认得工作区结果里的两个字段（`pushed` / `error`），所以
 * "3 个工作区有冲突待裁决""2 个工作区已忽略"这类话根本说不出来；
 * 失败原因还会把 `no-path` / `merge` 这种裸 token 直接拼给用户看。
 *
 * 现在统一走 `domain/outcomes.js` 的 tally：ok / skip / warn / error 四级，
 * 失败原因用 `errorLabel()` 翻译。
 *
 * 另一个修掉的老毛病：以前 `r.error` 一存在就整句返回，于是"2 个工作区失败"
 * 的明细永远看不到（`result.error` 恰好就是由它拼出来的）。现在只有**没有更多细节**时
 * 才走那句简短结论。
 */
import { firstLine } from '../shared/format.js';
import { tallyOutcomes, errorLabel } from '../domain/outcomes.js';

export function summarize(r) {
  if (!r) return '无结果';

  const parts = [];
  const workspaces = r.workspaces || [];
  const tally = tallyOutcomes(workspaces);

  // 只有"没有别的细节可说"时，才用那句简短结论兜住
  if (r.error && !(r.conflicts || []).length && !tally.error) {
    return `未完成：${r.error}`;
  }

  if (r.direction === 'push') {
    if (r.commits?.length) parts.push(`提交 ${r.commits.length} 项快照`);
    if (r.pushed?.length) parts.push('已推送至远端');
    else if (!r.commits?.length) parts.push('无需上传的改动');
  } else {
    if (r.applied?.length) parts.push(`写入 ${r.applied.length} 个文件`);
    if (r.merged?.length) parts.push(`自动合并 ${r.merged.length} 个文件`);
  }

  if (r.conflicts?.length) parts.push(`${r.conflicts.length} 项冲突待裁决`);

  // 工作区：按结果分别说，不再只认 pushed / error
  if (tally.byOutcome.pushed) parts.push(`已推送 ${tally.byOutcome.pushed} 个工作区`);
  if (tally.byOutcome.pulled) parts.push(`已取回 ${tally.byOutcome.pulled} 个工作区`);
  if (tally.byOutcome.held) parts.push(`${tally.byOutcome.held} 个工作区有冲突待裁决`);
  if (tally.byOutcome.ignored) parts.push(`${tally.byOutcome.ignored} 个工作区已忽略`);
  if (tally.byOutcome.skipped) parts.push(`${tally.byOutcome.skipped} 个工作区已跳过`);

  if (tally.error) {
    parts.push(`${tally.error} 个工作区失败：`
      + tally.failed.slice(0, 2)
        .map((w) => `${w.title || w.path}（${firstLine(errorLabel(w.error))}）`)
        .join('；')
      + (tally.failed.length > 2 ? `；…还有 ${tally.failed.length - 2} 个` : ''));
  }

  if (r.error) parts.unshift(`未完成：${r.error}`);

  if (!parts.length) parts.push('已是最新');
  return parts.join('；');
}
