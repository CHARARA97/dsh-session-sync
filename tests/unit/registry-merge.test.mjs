import assert from 'node:assert/strict';
import { mergeWorkspaceRegistry } from '../../src/domain/registry-merge.js';

const results = [];
function step(name, fn) {
  try { fn(); results.push(['ok', name]); process.stdout.write(`  ✓ ${name}\n`); }
  catch (e) { results.push(['fail', name, e]); process.stdout.write(`  ✗ ${name}\n    ${e?.message || e}\n`); }
}

const ws = (id, title, sessionIds) => ({ path: `/p/${id}`, title, sessionIds, createdAt: 't', updatedAt: 't' });
const reg = (workspaces, global = {}) => JSON.stringify({
  unit: { name: 'workspace', version: 2 },
  global: { initialized: true, workspaceIds: Object.keys(workspaces), archivedSessionIds: [], pinnedSessionIds: [], ...global },
  tables: { workspaces },
}, null, 2);

step('真实事故：远端登记了会话、本机没登记 → 并集必须保留远端那条', () => {
  const base = reg({ w1: ws('w1', 'default', ['old']) });
  const ours = reg({ w1: ws('w1', 'default', ['old', 'local-new']) });
  const theirs = reg({ w1: ws('w1', 'default', ['old', 'remote-new']) });
  const m = mergeWorkspaceRegistry(base, ours, theirs);
  assert.equal(m.ok, true, m.reason);
  const got = JSON.parse(m.text);
  assert.deepEqual(got.tables.workspaces.w1.sessionIds, ['old', 'local-new', 'remote-new']);
});

step('本机没登记、远端新增 → 必须保留（这就是「未分组」的成因）', () => {
  const base = reg({ w1: ws('w1', 'default', []) });
  const ours = reg({ w1: ws('w1', 'default', ['mine']) });
  const theirs = reg({ w1: ws('w1', 'default', ['theirs']) });
  const m = mergeWorkspaceRegistry(base, ours, theirs);
  const ids = JSON.parse(m.text).tables.workspaces.w1.sessionIds;
  assert.ok(ids.includes('theirs'), '远端登记不能被丢弃');
  assert.ok(ids.includes('mine'));
});

step('一方删除会话、另一方没动过 → 删除生效', () => {
  const base = reg({ w1: ws('w1', 'default', ['a', 'b']) });
  const ours = reg({ w1: ws('w1', 'default', ['a']) });
  const theirs = reg({ w1: ws('w1', 'default', ['a', 'b']) });
  const ids = JSON.parse(mergeWorkspaceRegistry(base, ours, theirs).text).tables.workspaces.w1.sessionIds;
  assert.deepEqual(ids, ['a']);
});

step('两边各自新建工作区 → 两个工作区都要在', () => {
  const base = reg({ w1: ws('w1', 'common', []) });
  const ours = reg({ w1: ws('w1', 'common', []), w2: ws('w2', 'only-ours', ['s1']) });
  const theirs = reg({ w1: ws('w1', 'common', []), w3: ws('w3', 'only-theirs', ['s2']) });
  const got = JSON.parse(mergeWorkspaceRegistry(base, ours, theirs).text);
  assert.deepEqual(Object.keys(got.tables.workspaces).sort(), ['w1', 'w2', 'w3']);
});

step('全局集合（归档/置顶）也按集合语义合并', () => {
  const base = reg({ w1: ws('w1', 'x', []) }, { archivedSessionIds: ['a'], pinnedSessionIds: [] });
  const ours = reg({ w1: ws('w1', 'x', []) }, { archivedSessionIds: ['a', 'ours'], pinnedSessionIds: ['p1'] });
  const theirs = reg({ w1: ws('w1', 'x', []) }, { archivedSessionIds: ['a', 'theirs'], pinnedSessionIds: ['p2'] });
  const got = JSON.parse(mergeWorkspaceRegistry(base, ours, theirs).text);
  assert.deepEqual(got.global.archivedSessionIds, ['a', 'ours', 'theirs']);
  assert.deepEqual(got.global.pinnedSessionIds, ['p1', 'p2']);
});

step('任一侧不是合法 JSON → 不下结论（交给上层裁决）', () => {
  const good = reg({ w1: ws('w1', 'x', []) });
  assert.equal(mergeWorkspaceRegistry(good, '{坏', good).ok, false);
  assert.equal(mergeWorkspaceRegistry(good, good, '[]').ok, false);
});

step('输出是 2 空格缩进的合法 JSON（与 DSH 写回格式一致）', () => {
  const good = reg({ w1: ws('w1', 'x', ['s']) });
  const m = mergeWorkspaceRegistry(good, good, good);
  assert.ok(m.text.includes('\n  "unit"'));
  assert.doesNotThrow(() => JSON.parse(m.text));
});

step('重复合并是幂等的（同样的输入再合一次不变）', () => {
  const base = reg({ w1: ws('w1', 'x', ['a']) });
  const ours = reg({ w1: ws('w1', 'x', ['a', 'b']) });
  const theirs = reg({ w1: ws('w1', 'x', ['a', 'c']) });
  assert.equal(mergeWorkspaceRegistry(base, ours, theirs).text, mergeWorkspaceRegistry(base, ours, theirs).text);
});

const failed = results.filter(([s]) => s === 'fail');
process.stdout.write(`\n${results.length - failed.length}/${results.length} 通过\n`);
if (failed.length) process.exitCode = 1;
