import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFsPort } from '../../src/adapters/fs-node/index.js';
import { createZstdPort } from '../../src/adapters/zstd-node/index.js';
import { collectAttachments, attachmentsMissingFor } from '../../src/app/attachments.js';
import { resolveMainPaths } from '../../src/app/scope.js';

const results = [];
function step(name, fn) {
  try { fn(); results.push(['ok', name]); process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { results.push(['fail', name, e]); process.stdout.write(`  ✗ ${name}\n    ${e?.message || e}\n`); }
}

const fsPort = createFsPort();
const zstd = createZstdPort();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-att-'));
const home = path.join(root, 'home');
const SID = 'session-aaaa1111-0000-4000-8000-00000000000a';
const REL = `sessions/--proj--/${SID}`;
const IMG = 'ae1e3f134c2a0cfa01cc793fabf7ee2b6e56be1c24b18b42bb38d986c0e9ec62';
const FILE_ID = '6adabd47f7abc0e245ca63eafa5437d2f0031017b6a28aaedbb70164d4e1740b';

/** 造一份会话日志：表头 + 一条带图片/文件 block 的 user 消息。 */
function writeSessionLog(withFile) {
  const rows = [
    JSON.stringify({ type: 'session', version: 4, id: SID, createdAt: 1791000000000, cwd: '/p' }),
    JSON.stringify({
      type: 'user/message',
      seq: 0,
      time: 1791000000001,
      data: {
        content: [
          { type: 'image', attachment: { attachmentId: `sha256:${IMG}`, mediaType: 'image/png' } },
          ...(withFile ? [{ type: 'file', attachment: { attachmentId: `sha256:${FILE_ID}` } }] : []),
        ],
      },
      surfaceOp: 'append',
    }),
  ];
  const buf = zstd.encode(`${rows.join('\n')}\n`);
  fs.mkdirSync(path.join(home, REL), { recursive: true });
  fs.writeFileSync(path.join(home, REL, 'session.v4.jsonl.zstd'), buf);
}

function writeObject(rel, body) {
  const abs = path.join(home, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}

step('附件对象存在时被收集进同步范围', () => {
  writeSessionLog(false);
  writeObject(`attachments/v1/objects/ae/${IMG}`, 'png-bytes');
  const got = collectAttachments(home, { relDir: REL }, fsPort, zstd);
  assert.equal(got.refs, 1);
  assert.deepEqual(got.paths, [`attachments/v1/objects/ae/${IMG}`]);
  assert.deepEqual(got.missing, []);
});

step('附件对象缺失时进 missing，而不是被静默跳过', () => {
  fs.rmSync(path.join(home, `attachments/v1/objects/ae/${IMG}`));
  const got = collectAttachments(home, { relDir: REL }, fsPort, zstd);
  assert.deepEqual(got.paths, []);
  assert.deepEqual(got.missing, [IMG]);
});

step('registry 范围的路径里带上附件对象', () => {
  writeObject(`attachments/v1/objects/ae/${IMG}`, 'png-bytes');
  const scope = resolveMainPaths(
    { scope: 'session', sessionIds: [SID] },
    {
      sessions: [{ id: SID, relDir: REL }],
      home,
      exists: fsPort.exists,
      projCachePath: () => null,
      attachmentPathsOf: (s) => collectAttachments(home, s, fsPort, zstd),
    },
  );
  assert.ok(scope.paths.includes(`attachments/v1/objects/ae/${IMG}`), `范围里应有附件：${scope.paths.join(',')}`);
  assert.ok(scope.paths.includes('storages/workspace.json'), '登记表仍在范围内');
  assert.equal(scope.attachments.total, 1);
  assert.deepEqual(scope.attachments.missing, []);
});

step('file block 走 file-objects 目录', () => {
  writeSessionLog(true);
  writeObject(`attachments/v1/file-objects/6a/${FILE_ID}`, 'file-bytes');
  const got = collectAttachments(home, { relDir: REL }, fsPort, zstd);
  assert.ok(got.paths.includes(`attachments/v1/file-objects/6a/${FILE_ID}`));
  assert.ok(got.paths.includes(`attachments/v1/objects/ae/${IMG}`));
});

step('attachmentsMissingFor 汇总缺附件（按会话去重）', () => {
  fs.rmSync(path.join(home, `attachments/v1/file-objects/6a/${FILE_ID}`));
  const got = attachmentsMissingFor(home, [REL, REL], fsPort, zstd);
  assert.equal(got.sessions, 1, '同一会话重复传入只算一次');
  assert.deepEqual(got.missing, [FILE_ID]);
  assert.equal(got.bySession.get(REL).length, 1);
});

step('会话日志读不到时返回空，不抛异常', () => {
  const got = collectAttachments(home, { relDir: 'sessions/--none--/session-nope' }, fsPort, zstd);
  assert.deepEqual(got, { paths: [], missing: [], refs: 0 });
});

fs.rmSync(root, { recursive: true, force: true });
const failed = results.filter(([s]) => s === 'fail');
process.stdout.write(`\n${results.length - failed.length}/${results.length} 通过\n`);
if (failed.length) process.exitCode = 1;
