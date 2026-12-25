/**
 * 传输进度条：把 git `--progress` 的快照画出来。
 *
 * 过程日志刻意只留 100% 行（1% 一行会淹掉日志），所以慢传输时日志长时间不动。
 * 这里补上「在动」的证据：阶段、百分比、字节、速率、预计剩余；
 * 超过阈值没有任何进度更新时改为心跳文案 —— 避免用户把「在传」当「卡死」，
 * 也避免像上次那样盲等 20 分钟、反复重试反而让传输从头开始。
 */
import { h } from '../react.js';
import { estimateRemaining } from '../../../domain/transfer-progress.js';

/** 超过这么久没有任何新进度/日志，就认为进入「等待远端」状态。 */
const SILENT_MS = 10000;

export function TransferBar({ transfer, running, lastAt, startedAt }) {
  if (!running) return null;
  const now = Date.now();
  const progressAt = transfer && typeof transfer.at === 'number' ? transfer.at : 0;
  const lastActivity = Math.max(progressAt, typeof lastAt === 'number' ? lastAt : 0);
  const silentMs = lastActivity ? now - lastActivity : 0;
  const started = typeof startedAt === 'number' && startedAt > 0 ? startedAt : 0;

  if (transfer) {
    const pct = Math.max(0, Math.min(100, Number(transfer.percent) || 0));
    const detail = [];
    if (transfer.total) detail.push(`${transfer.done ?? 0}/${transfer.total}`);
    if (transfer.bytesText) detail.push(transfer.bytesText);
    if (transfer.speed) detail.push(transfer.speed);
    const remaining = started ? estimateRemaining(transfer, now - started) : null;
    if (remaining) detail.push(`预计 ${remaining}`);
    return h('div', { className: 'dcs-transfer' },
      h('div', { className: 'dcs-transfer-row' },
        h('span', { className: 'dcs-transfer-phase' }, `${transfer.phase} ${pct}%`),
        h('span', { className: 'dcs-transfer-detail' }, detail.join(' · '))),
      h('div', { className: 'dcs-transfer-track' },
        h('div', { className: 'dcs-transfer-fill', style: { width: pct + '%' } })),
      silentMs > SILENT_MS
        ? h('div', { className: 'dcs-transfer-idle' }, `已 ${Math.round(silentMs / 1000)} 秒没有新进度…`)
        : null);
  }

  if (silentMs > SILENT_MS) {
    return h('div', { className: 'dcs-transfer dcs-transfer-wait' },
      `仍在等待远端响应（已 ${Math.round(silentMs / 1000)} 秒）…`);
  }
  return null;
}
