import assert from 'node:assert/strict';
import { attachmentRefsFromLog, attachmentRelCandidates } from '../../src/domain/session-attachments.js';

const SHA_IMG = 'ae1e3f134c2a0cfa01cc793fabf7ee2b6e56be1c24b18b42bb38d986c0e9ec62';
const SHA_FILE = '6adabd47f7abc0e245ca63eafa5437d2f0031017b6a28aaedbb70164d4e1740b';

const results = [];
function step(name, fn) {
  try { fn(); results.push(['ok', name]); process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { results.push(['fail', name, e]); process.stdout.write(`  ✗ ${name}\n    ${e?.message || e}\n`); }
}

const line = (obj) => JSON.stringify(obj);

step('从历史里认出图片 block 的 attachmentId', () => {
  const text = line({
    type: 'user/message',
    data: { content: [{ type: 'image', attachment: { attachmentId: `sha256:${SHA_IMG}`, mediaType: 'image/png' } }] },
  });
  const refs = attachmentRefsFromLog(text);
  assert.equal(refs.size, 1);
  assert.equal(refs.get(SHA_IMG), 'image');
});

step('从历史里认出 file block 的 attachmentId（落到 file-objects）', () => {
  const text = line({
    type: 'tool/result',
    data: { message: { content: [{ type: 'file', attachment: { attachmentId: `sha256:${SHA_FILE}` } }] } },
  });
  const refs = attachmentRefsFromLog(text);
  assert.equal(refs.get(SHA_FILE), 'file');
  assert.deepEqual(attachmentRelCandidates(SHA_FILE, 'file'), [`attachments/v1/file-objects/6a/${SHA_FILE}`]);
});

step('对象路径按 sha 前两位分桶（与 DSH 的存储布局一致）', () => {
  const [p] = attachmentRelCandidates(SHA_IMG, 'image');
  assert.equal(p, `attachments/v1/objects/ae/${SHA_IMG}`);
});

step('只出现在普通文本里的 attachmentId 不算引用', () => {
  const text = line({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: `提到 ${SHA_IMG} 而已` }] } } });
  assert.equal(attachmentRefsFromLog(text).size, 0);
});

step('类别未知时两个候选路径都给（图片优先）', () => {
  const c = attachmentRelCandidates(SHA_IMG);
  assert.equal(c.length, 2);
  assert.ok(c[0].includes('/objects/'));
  assert.ok(c[1].includes('/file-objects/'));
});

step('坏行被跳过，不影响其余事件', () => {
  const text = ['{坏行', line({
    type: 'user/message',
    data: { content: [{ type: 'image', attachment: { attachmentId: `sha256:${SHA_IMG}` } }] },
  })].join('\n');
  const refs = attachmentRefsFromLog(text);
  assert.equal(refs.size, 1);
});

step('空输入与非法 id 不产生引用', () => {
  assert.equal(attachmentRefsFromLog('').size, 0);
  assert.equal(attachmentRefsFromLog(null).size, 0);
  const bad = line({ type: 'image', attachment: { attachmentId: 'sha256:not-hex' } });
  assert.equal(attachmentRefsFromLog(bad).size, 0);
});

const failed = results.filter(([s]) => s === 'fail');
process.stdout.write(`\n${results.length - failed.length}/${results.length} 通过\n`);
if (failed.length) process.exitCode = 1;
