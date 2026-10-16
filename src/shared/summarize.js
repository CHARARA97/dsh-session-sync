/**
 * 一次操作结果 → 一句话（给界面和 agent 工具共用）。
 *
 * 修掉的旧毛病：`result.applied` 从来没有被填充过，而这里却统计它 ——
 * 于是"写入 N 个文件"永远不会出现。现在 pull 侧会真的把它填上
 * （取回后工作树里实际变化的文件），`merged` 单独统计内容合并。
 */
import { firstLine } from './format.js';

export function summarize(r) {
  if (!r) return '无结果';
  if (r.error) return `未完成：${r.error}`;

  const parts = [];
  if (r.direction === 'push') {
    if (r.commits?.length) parts.push(`提交 ${r.commits.length} 项快照`);
    if (r.pushed?.length) parts.push('已推送至远端');
    else if (!r.commits?.length) parts.push('无需上传的改动');
    const ws = (r.workspaces || []).filter((w) => w.pushed);
    if (ws.length) parts.push(`已推送 ${ws.length} 个工作区`);
  } else {
    if (r.applied?.length) parts.push(`写入 ${r.applied.length} 个文件`);
    if (r.merged?.length) parts.push(`自动合并 ${r.merged.length} 个文件`);
  }

  if (r.conflicts?.length) parts.push(`${r.conflicts.length} 项冲突待裁决`);

  const wserr = (r.workspaces || []).filter((w) => w.error);
  if (wserr.length) {
    parts.push(`${wserr.length} 个工作区失败：`
      + wserr.slice(0, 2).map((w) => `${w.title}（${firstLine(String(w.error))}）`).join('；')
      + (wserr.length > 2 ? `；…还有 ${wserr.length - 2} 个` : ''));
  }

  if (!parts.length) parts.push('已是最新');
  return parts.join('；');
}
