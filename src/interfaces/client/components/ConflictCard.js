/**
 * 单个待裁决冲突卡：两侧内容对比、损坏日志的截断修复、裁决选项。
 */
import { h } from '../react.js';
import { Segmented } from './Segmented.js';
import {
  reasonLabel, reasonCode, isDeleteReason, isRepairableReason, optionsFor,
} from '../conflict-options.js';
import { fmtSize } from '../format.js';

export function ConflictCard({ conflict, decisions, onDecide, onPreview, preview, repair, onRepair, onRepairApply }) {
      const choice = decisions[conflict.id];
      const p = preview && preview.id === conflict.id ? preview.data : null;
      const reason = reasonLabel(conflict.reason);
      const code = reasonCode(conflict.reason);
      // 日志损坏不能用「保留本机 / 采用远端」解决 —— 两个版本都可能打不开。
      // 唯一安全的修法是截断到最后一个合法前缀（不触碰 seq 编号，引用不会错位）。
      // 「可修复」这个判定也来自登记表，不在这里再写一份原因清单
      const broken = isRepairableReason(conflict.reason);
      const mine = repair && repair.rel === conflict.path ? repair : null;
      const fmtTime = (t) => (typeof t === 'number' ? new Date(t).toLocaleString() : '—');
      const options = optionsFor(conflict);
      return h('div', { className: 'dcs-cf' },
        h('div', { className: 'dcs-cf-h', title: conflict.path }, conflict.title || conflict.path),
        h('div', { className: 'dcs-t2' },
          `${conflict.repo === 'main' ? '主数据' : '工作区'}${code ? ` · ${code}` : ''} · ${reason} · ${conflict.path}`),
        isDeleteReason(conflict.reason) ? h('div', { className: 'dcs-note' }, '删除类裁决的两种选择分别对应「删除」与「保持现状」，建议先查看两侧内容。') : null,
        broken ? h('div', { className: 'dcs-note' }, '日志已损坏（seq 不连续或重复），DSH 会拒绝加载整个会话。修法是截断到最后一个合法的前缀 —— 保留的部分一定完好，代价是对话会在某处提前结束。') : null,
        broken ? h('div', { className: 'dcs-row', style: { marginTop: 8 } },
          h('button', { className: 'dcs-btn dcs-btn-primary', type: 'button', disabled: !!mine?.busy, onClick: () => onRepair(conflict) },
            mine?.preview ? '重新预览' : '预览修复')) : null,
        mine?.preview ? h('div', { className: 'dcs-note', style: { marginTop: 6 } },
          `共 ${mine.preview.totalRows} 行：保留 ${mine.preview.keepRows} 行，丢弃 ${mine.preview.dropRows} 行（第 ${mine.preview.firstProblem.line} 行 ${mine.preview.firstProblem.reason}：期望 seq ${mine.preview.firstProblem.expected}，实际 ${mine.preview.firstProblem.got}）`,
          h('br'),
          `丢弃的时间范围：${fmtTime(mine.preview.droppedFrom)} ~ ${fmtTime(mine.preview.droppedTo)}；类型：${(mine.preview.droppedTypes || []).join('、') || '(未知)'}`,
          h('br'),
          '执行前会把原件备份到 <DSH_HOME>/.chat-sync/session-backup/，随时可以手工换回。') : null,
        mine?.preview ? h('div', { className: 'dcs-row', style: { marginTop: 6 } },
          h('button', { className: 'dcs-btn dcs-btn-danger', type: 'button', disabled: !!mine.busy, onClick: onRepairApply },
            mine.busy ? '正在截断…' : `确认截断（丢弃 ${mine.preview.dropRows} 行）`)) : null,
        mine?.msg ? h('div', { className: mine.msg.startsWith('已修复') || mine.msg.includes('本来就是合法') ? 'dcs-ok' : 'dcs-err', style: { marginTop: 6 } }, mine.msg) : null,
        h('div', { className: 'dcs-row', style: { marginTop: 8 } },
          h(Segmented, {
            value: choice || '',
            onChange: (v) => onDecide(conflict.id, v),
            options,
          }),
          h('button', { className: 'dcs-btn dcs-btn-outline', type: 'button', onClick: () => onPreview(conflict) },
            p ? '刷新对比' : '查看两侧内容'),
          choice ? h('span', { className: 'dcs-ok' }, '已选') : h('span', { className: 'dcs-note' }, '未选')),
        p && p.ok !== false && p.kind === 'session' ? h('div', { className: 'dcs-grid', style: { marginTop: 8 } },
          h('div', null,
            h('div', { className: 'dcs-lab' }, `本机（${p.local?.events ?? 0} 条事件）`),
            h('div', { className: 'dcs-pre' }, (p.local?.messages || []).slice(-4).map((m) => `${m.role === 'user' ? '你' : '助手'}：${m.text}`).join('\n\n') || p.local?.reason || '(空)')),
          h('div', null,
            h('div', { className: 'dcs-lab' }, `远端（${p.remote?.events ?? 0} 条事件）`),
            h('div', { className: 'dcs-pre' }, (p.remote?.messages || []).slice(-4).map((m) => `${m.role === 'user' ? '你' : '助手'}：${m.text}`).join('\n\n') || p.remote?.reason || '(空)'))) : null,
        p && p.ok !== false && p.kind === 'text' ? h('div', { className: 'dcs-grid', style: { marginTop: 8 } },
          h('div', null,
            h('div', { className: 'dcs-lab' }, '本机'),
            h('div', { className: 'dcs-pre' }, p.local ? (p.local.binary ? `(二进制 ${fmtSize(p.local.bytes)})` : p.local.text) : '（本机无此文件）')),
          h('div', null,
            h('div', { className: 'dcs-lab' }, '远端'),
            h('div', { className: 'dcs-pre' }, p.remote ? (p.remote.binary ? `(二进制 ${fmtSize(p.remote.bytes)})` : p.remote.text) : '（未留存远端版本）'))) : null,
        p && p.ok === false ? h('div', { className: 'dcs-err', style: { marginTop: 6 } }, String(p.error)) : null);
    }
