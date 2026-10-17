/**
 * 横切文案守卫。
 *
 * 起因：`'已有同步任务进行中，请稍后重试。'` 曾经在 11 个地方各写一遍、
 * `'method not allowed'` 也是 11 遍。改一次措辞要改十几处，漏一处就变成
 * "同一个错误偶尔换个说法"。
 *
 * 这里断言：**每条登记文案在 src 里只出现一次**（即只出现在 messages.js 里）。
 * 想加一句新文案？加进登记表；想改措辞？改一处。
 *
 * 运行：node tests/unit/messages.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { step, finish } from '../helpers/harness.mjs';
import { MESSAGES, MESSAGE_VALUES } from '../../src/shared/messages.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SRC = path.join(ROOT, 'src');
const MESSAGES_FILE = path.join(SRC, 'shared', 'messages.js');

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(abs, out);
    else if (ent.name.endsWith('.js')) out.push(abs);
  }
  return out;
}

const files = walk(SRC);

await step('文案表非空，且每个键都是 UPPER_SNAKE、每条都是非空字符串', () => {
  assert.ok(MESSAGE_VALUES.length >= 8, `登记的文案太少（${MESSAGE_VALUES.length}），是不是漏搬了？`);
  for (const [key, text] of Object.entries(MESSAGES)) {
    assert.match(key, /^[A-Z][A-Z0-9_]*$/, `键名不规范：${key}`);
    assert.equal(typeof text, 'string');
    assert.ok(text.trim().length > 2, `文案 ${key} 太短或为空`);
  }
  assert.equal(new Set(MESSAGE_VALUES).size, MESSAGE_VALUES.length, '存在重复文案（同一个说法登记了两条）');
});

await step('每条登记文案在 src 里只出现一次（只在 messages.js 里）', () => {
  // 归一化：忽略末尾标点。真实踩过——`routes.js` 里有一份"少了句号"的副本，
  // 精确匹配放过了它，于是同一句话在界面上有两种标点。
  const norm = (s) => String(s).trim().replace(/[。．.！!？?]+$/u, '');
  const offenders = [];
  for (const [key, text] of Object.entries(MESSAGES)) {
    const needle = norm(text);
    for (const abs of files) {
      if (abs === MESSAGES_FILE) continue;
      const code = fs.readFileSync(abs, 'utf8');
      if (norm(code).includes(needle)) {
        offenders.push(`${key}（"${text}"）出现在 ${path.relative(ROOT, abs)}`);
      }
    }
  }
  assert.deepEqual(offenders, [],
    '以下文案在登记表之外还有硬编码副本，请改成 MESSAGES.<KEY>：\n  ' + offenders.join('\n  '));
});

await step('曾经重复 11 次的句子只剩一处', () => {
  const busyCount = files
    .filter((abs) => abs !== MESSAGES_FILE)
    .filter((abs) => fs.readFileSync(abs, 'utf8').includes(MESSAGES.BUSY)).length;
  assert.equal(busyCount, 0, `"${MESSAGES.BUSY}" 仍有 ${busyCount} 处硬编码`);
  const methodCount = files
    .filter((abs) => abs !== MESSAGES_FILE)
    .filter((abs) => fs.readFileSync(abs, 'utf8').includes(MESSAGES.METHOD_NOT_ALLOWED)).length;
  assert.equal(methodCount, 0, `"${MESSAGES.METHOD_NOT_ALLOWED}" 仍有 ${methodCount} 处硬编码`);
});

await step('强制覆盖的两种说法已统一成一句', () => {
  const all = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.equal(all.includes('mode 只能是 pull 或 push。'), false, '旧的简短说法应当已经消失');
});

finish();
