/**
 * 冲突裁决区：逐项 ConflictCard + 「一键全部设为」+ 应用 / 放弃。
 *
 * 就地反馈（cfMsg）刻意留在这个区块里 —— 它必须出现在用户正在看的地方，
 * 而不是面板顶部的 busyMsg。
 */
import { h } from '../react.js';
import { ConflictCard } from './ConflictCard.js';

export function ConflictPanel({
  pending, decisions, setDecisions, preview, repair,
  running, cfMsg, conflictCount, chosenCount, bulkChoices,
  onPreview, onRepair, onRepairApply, onApplyBulk, onApply, onDiscard,
}) {
  if (!conflictCount) return null;
  return h('div', { className: 'dcs-card' },
    h('div', { className: 'dcs-row' },
      h('div', { className: 'dcs-lab' }, `待裁决冲突（${conflictCount} 项）`),
      h('div', { className: 'dcs-spread' }),
      h('span', { className: chosenCount ? 'dcs-pill is-differs' : 'dcs-pill' }, `已选 ${chosenCount} / ${conflictCount}`)),
    h('div', { className: 'dcs-note', style: { marginBottom: 10 } },
      '以下条目双方均已修改，自动合并会丢失内容，故暂停于此。本机文件未改动。可分批裁决。'),
    pending.flatMap((p) => p.conflicts.map((c) => h(ConflictCard, {
      key: c.id,
      conflict: c,
      decisions,
      onDecide: (id, v) => setDecisions((prev) => ({ ...prev, [id]: v })),
      onPreview,
      preview,
      repair,
      onRepair,
      onRepairApply,
    }))),
    // 一键全选单独一行：选项最多 5 个，挤在主动作旁边会把「应用」埋掉
    bulkChoices.length ? h('div', { className: 'dcs-row', style: { marginTop: 12 } },
      h('span', { className: 'dcs-note' }, '一键全部设为：'),
      bulkChoices.map((o) => h('button', {
        key: o.value,
        className: 'dcs-btn dcs-btn-outline',
        type: 'button',
        disabled: running,
        title: `把支持这一选项的 ${o.n} 项一次全设为「${o.label}」（会覆盖已选的）`,
        onClick: () => onApplyBulk(o.value),
      }, `${o.label}（${o.n}）`))) : null,
    h('div', { className: 'dcs-row', style: { marginTop: 8 } },
      h('button', {
        className: 'dcs-btn dcs-btn-primary',
        type: 'button',
        disabled: running || !chosenCount,
        onClick: onApply,
      }, chosenCount ? `应用所选 ${chosenCount} 项` : '应用所选项目'),
      h('button', { className: 'dcs-btn dcs-btn-danger', type: 'button', disabled: running, onClick: onDiscard }, '放弃本次裁决记录')),
    cfMsg ? h('div', { className: cfMsg.startsWith('已应用') || cfMsg.startsWith('已把') ? 'dcs-ok' : 'dcs-err', style: { marginTop: 8 } }, cfMsg) : null,
    h('div', { className: 'dcs-note', style: { marginTop: 8 } },
      '「两版均保留」：会话将远端版本导入为新会话（不覆盖本机原会话），其他文件另存为 <文件名>.remote-<时间>。'));
}
