import assert from 'node:assert/strict';
import { parseTransferLine, parseSize, estimateRemaining } from '../../src/domain/transfer-progress.js';
import { logTransfer } from '../../src/app/log-transfer.js';
import { ProgressLog } from '../../src/adapters/reporter/index.js';

const results = [];
function step(name, fn) {
  try { fn(); results.push(['ok', name]); process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { results.push(['fail', name, e]); process.stdout.write(`  ✗ ${name}\n    ${e?.message || e}\n`); }
}

step('解析 Receiving objects（带大小与速率）', () => {
  const p = parseTransferLine('Receiving objects:  87% (126/144), 42.5 MiB | 50.0 KiB/s');
  assert.equal(p.phase, 'Receiving objects');
  assert.equal(p.percent, 87);
  assert.equal(p.done, 126);
  assert.equal(p.total, 144);
  assert.equal(p.bytesText, '42.5 MiB');
  assert.equal(p.bytes, Math.round(42.5 * 1048576));
  assert.equal(p.speed, '50.0 KiB/s');
  assert.equal(p.remote, false);
});

step('解析 Resolving deltas（无大小）', () => {
  const p = parseTransferLine('Resolving deltas:  35% (51/144)');
  assert.equal(p.phase, 'Resolving deltas');
  assert.equal(p.percent, 35);
  assert.equal(p.bytes, null);
  assert.equal(p.speed, null);
});

step('解析 remote: 前缀的服务端进度', () => {
  const p = parseTransferLine('remote: Counting objects: 100% (144/144), done.');
  assert.equal(p.phase, 'Counting objects');
  assert.equal(p.percent, 100);
  assert.equal(p.remote, true);
  assert.equal(p.speed, null);
});

step('解析 Writing objects 的 done 后缀', () => {
  const p = parseTransferLine('Writing objects: 100% (144/144), 42.5 MiB | 50.0 KiB/s, done.');
  assert.equal(p.phase, 'Writing objects');
  assert.equal(p.percent, 100);
  assert.equal(p.speed, '50.0 KiB/s');
});

step('非进度行返回 null', () => {
  assert.equal(parseTransferLine('Enumerating objects: 661'), null);
  assert.equal(parseTransferLine('Total 144 (delta 51), reused 0 (delta 0)'), null);
  assert.equal(parseTransferLine(''), null);
  assert.equal(parseTransferLine('some random line'), null);
});

step('parseSize 认 KiB / MiB / GiB，认不出给 null', () => {
  assert.equal(parseSize('1 KiB'), 1024);
  assert.equal(parseSize('42.5 MiB'), Math.round(42.5 * 1048576));
  assert.equal(parseSize('1 GiB'), 1073741824);
  assert.equal(parseSize('nonsense'), null);
  assert.equal(parseSize(''), null);
});

step('estimateRemaining 用已耗时按百分比外推', () => {
  assert.equal(estimateRemaining({ percent: 50 }, 60000), '约 1 分钟');
  assert.equal(estimateRemaining({ percent: 0 }, 60000), null);
  assert.equal(estimateRemaining({ percent: 100 }, 60000), null);
  assert.equal(estimateRemaining({ percent: 50 }, 0), null);
});

step('logTransfer：不写日志的进度也更新 transfer 快照', () => {
  const log = new ProgressLog();
  logTransfer(log, 'fetch', 'Receiving objects:  87% (126/144), 42.5 MiB | 50.0 KiB/s');
  assert.equal(log.entries.length, 0, '87% 不该写进日志（会淹）');
  assert.equal(log.transfer.phase, 'Receiving objects');
  assert.equal(log.transfer.percent, 87);
  assert.equal(log.transfer.prefix, 'fetch');
});

step('logTransfer：100% 行仍然写日志，且更新 transfer', () => {
  const log = new ProgressLog();
  logTransfer(log, 'push', 'Writing objects: 100% (144/144), 42.5 MiB | 50.0 KiB/s, done.');
  assert.equal(log.entries.length, 1, '100% 行应写日志');
  assert.equal(log.transfer.percent, 100);
});

step('logTransfer：\\r 刷新的多帧都更新快照（最终取最后一帧）', () => {
  const log = new ProgressLog();
  logTransfer(log, 'fetch', 'Receiving objects:  10% (14/144), 1.0 MiB\rReceiving objects:  60% (86/144), 12.0 MiB\r');
  assert.equal(log.transfer.percent, 60);
  assert.equal(log.transfer.bytesText, '12.0 MiB');
});

const failed = results.filter(([s]) => s === 'fail');
process.stdout.write(`\n${results.length - failed.length}/${results.length} 通过\n`);
if (failed.length) process.exitCode = 1;
