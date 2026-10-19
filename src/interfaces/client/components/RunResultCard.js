/**
 * 上次操作的结果卡（方向 / 范围 / 耗时、失败的工作区、写入与合并计数、新会话提醒）。
 */
import { h } from '../react.js';
import { outcomeLabel, errorLabel, tallyOutcomes } from '../../../domain/outcomes.js';

export function RunResultCard({ runSummary, res }) {
  if (!runSummary) return null;
  // 唯一统计处：与宿主端 summarize / operationOk 用的是同一个函数
  // 返回形状见 domain/outcomes.js 的 Tally
  /** @type {object} */
  const tally = tallyOutcomes((res && res.workspaces) || []);
  return h('div', { className: 'dcs-card' },
    h('div', { className: 'dcs-lab' },
      `上次操作：${runSummary.direction === 'push' ? '推送' : runSummary.direction === 'pull' ? '取回' : runSummary.direction} · ${runSummary.scope === 'all' ? '全部会话' : runSummary.scope === 'session' ? '单个会话' : runSummary.scope} · ${Math.round((runSummary.durationMs || 0) / 1000)}s`),
    h('div', { className: runSummary.error ? 'dcs-err' : 'dcs-ok', style: { marginTop: 4 } }, runSummary.error || '成功'),
    // 工作区结果走与宿主端同一张表（domain/outcomes.js）：
    // 以前这里直接显示 w.error，于是界面上会出现「项目A：no-path」这种英文代号。
    res && tally.error
      ? h('div', { style: { marginTop: 6 } },
        h('div', { className: 'dcs-lab' }, '失败的工作区'),
        tally.failed.map((w) => h('div', { key: w.id, className: 'dcs-err', style: { marginTop: 2 } },
          `${w.title || w.id}：${String(errorLabel(w.error)).split('\n')[0]}`)))
      : null,
    res && (tally.byOutcome.held || tally.byOutcome.ignored || tally.byOutcome.skipped)
      ? h('div', { className: 'dcs-note', style: { marginTop: 4 } },
        [
          tally.byOutcome.held ? `${tally.byOutcome.held} 个工作区有冲突待裁决` : '',
          tally.byOutcome.ignored ? `${tally.byOutcome.ignored} 个已忽略` : '',
          tally.byOutcome.skipped ? `${tally.byOutcome.skipped} 个已跳过（${outcomeLabel('skipped')}）` : '',
        ].filter(Boolean).join(' · '))
      : null,
    res && res.applied && res.applied.length
      ? h('div', { className: 'dcs-note', style: { marginTop: 4 } }, `写入 ${res.applied.length} 个文件；自动合并 ${(res.merged || []).length} 个`)
      : null,
    res && res.pushed && res.pushed.length
      ? h('div', { className: 'dcs-note', style: { marginTop: 4 } }, '已推送至远端。')
      : null,
    res && (res.applied || []).some((x) => x.added)
      ? h('div', { className: 'dcs-warn', style: { marginTop: 4 } }, '本次取回包含新会话，需刷新 DSH 后才会出现在侧栏（必要时重启）。')
      : null);
}
