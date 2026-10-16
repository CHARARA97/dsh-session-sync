/**
 * P1a domain 单测：单元分类 / 忽略 / 裁决记忆 / 路径解析。
 *
 * 这些是纯函数，所以测试不需要临时目录、不需要 git、不碰真实 ~/.dsh。
 * 运行：node tests/unit/domain.test.mjs
 */
import assert from 'node:assert/strict';
import { step, finish } from '../helpers/harness.mjs';

import {
  classifyState, refineA4, STATE_LABEL, NEEDS_DECISION_STATES, STATE_RANK,
} from '../../src/domain/classify.js';
import {
  unitKindOf, looksBinary, holdReasonText, HOLD_REASONS, DELETE_REASONS,
  isSessionLogPath, isRegenerableCache, sessionIdOfPath, sessionCacheIdOf, shortId,
} from '../../src/domain/unit.js';
import {
  parseIgnoreRules, matchIgnoreRule, matchIgnoreRules, matchIgnore, mergeIgnoreRules, isMutedPath,
} from '../../src/domain/ignore.js';
import {
  decisionKey, isDeleteReason, rememberedChoice, shouldAskDelete, applyDecision,
} from '../../src/domain/decisions.js';
import { resolveWorkspacePath, basename, remapHomePrefix, sessionSlugFromCwd } from '../../src/domain/paths.js';

/** 造一个版本的形状：V('abc') / null */
const V = (sha) => (sha === null || sha === undefined ? null : { sha, mode: '100644' });

/* ================= 1. classifyState ================= */

await step('classifyState：分类器可达的 11 种状态各至少一条用例', () => {
  const cases = [
    // b, l, r, 期望
    [V('b'), V('b'), V('b'), 'A1'],   // 已同步
    [V('b'), V('l'), V('b'), 'A2'],   // 仅本端改
    [V('b'), V('b'), V('r'), 'A3'],   // 仅远端改
    [V('b'), V('l'), V('r'), 'A4'],   // 两边都改（能否合并交内容层）
    [null, V('l'), null, 'A6'],       // 本端新增
    [null, null, V('r'), 'A7'],       // 远端新增
    [null, V('l'), V('r'), 'A8'],     // 双方独立新增同一 id
    [V('b'), null, V('b'), 'A9'],     // 本端删除、远端未改
    [V('b'), V('b'), null, 'A11'],    // 远端删除、本端未改
    [V('b'), null, V('r'), 'A12'],    // 本端删除 + 远端修改
    [V('b'), V('l'), null, 'A13'],    // 远端删除 + 本端修改
  ];
  for (const [b, l, r, want] of cases) {
    assert.equal(classifyState(b, l, r), want,
      `classifyState(${JSON.stringify(b)},${JSON.stringify(l)},${JSON.stringify(r)}) 应为 ${want}`);
  }
  assert.equal(new Set(cases.map((c) => c[3])).size, 11, '应覆盖 11 个分类器可达状态');
});

await step('规格 13 态里 A5 / A10 不由分类器产出（各自的出处与遮蔽关系）', () => {
  // A5 =「两边都改·真冲突」：分类层只看到 A4，能不能拼上要问内容层
  assert.equal(classifyState(V('b'), V('l'), V('r')), 'A4');
  assert.equal(refineA4(true), 'A4');    // 内容层合并成功
  assert.equal(refineA4(false), 'A5');   // 会话分叉 / 文本重叠 / 二进制 → 真冲突

  // A10 =「双方均已删除」：l 与 r 都不存在时，`same(l, r)` 先命中 A1，
  // 所以 A10 分支在旧实现里就是**够不着的死代码**（顺序是规格，不能为它调整）。
  // 语义上二者等价：A1 与 A10 在表 B/表 C 里都是"什么都不做"。
  assert.equal(classifyState(V('b'), null, null), 'A1', '双方都删除被 A1 遮蔽');
  assert.equal(classifyState(null, null, null), 'A1');
  // 穷举三态的取值组合，确认 A5/A10 真的不可达
  const shapes = [null, V('b'), V('l'), V('r')];
  const reachable = new Set();
  for (const b of shapes) for (const l of shapes) for (const r of shapes) {
    reachable.add(classifyState(b, l, r));
  }
  assert.equal(reachable.has('A5'), false, 'A5 不由 classifyState 产出');
  assert.equal(reachable.has('A10'), false, 'A10 不由 classifyState 产出（被 A1 遮蔽）');
  assert.equal(reachable.size, 11, `可达状态应为 11 个，实际 ${[...reachable].sort().join(',')}`);
});

await step('classifyState：判定顺序（提前 return 的先后本身就是规格）', () => {
  // l === r 但都不等于 b：必须先命中 A1，而不是 A2/A3/A4
  assert.equal(classifyState(V('b'), V('x'), V('x')), 'A1', '两边都等于新版本 = 已同步');
  // l === b，r 不同：A3（仅远端改），不能落到 A4
  assert.equal(classifyState(V('b'), V('b'), V('r')), 'A3');
  // r === b，l 不同：A2（仅本端改），不能落到 A4
  assert.equal(classifyState(V('b'), V('l'), V('b')), 'A2');
  // 无共同祖先，两边新增且**内容相同** → A1（same(l,r) 早于 A8）
  assert.equal(classifyState(null, V('x'), V('x')), 'A1');
  // 无共同祖先，两边新增且内容不同 → A8
  assert.equal(classifyState(null, V('x'), V('y')), 'A8');
  // 删除分支必须早于"仅远端改/仅本端改"：b 在、l 没了、r === b → A9，而不是 A3/A10
  assert.equal(classifyState(V('b'), null, V('b')), 'A9');
  // 三方全缺 → same(l,r) 为真 → A1（旧实现如此）
  assert.equal(classifyState(null, null, null), 'A1');
});

/* ================= 2. 状态表文案与集合 ================= */

await step('STATE_LABEL：14 个 key 齐全且非空', () => {
  const keys = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'A11', 'A12', 'A13', 'IGNORED'];
  assert.deepEqual(Object.keys(STATE_LABEL).sort(), [...keys].sort());
  for (const k of keys) {
    assert.equal(typeof STATE_LABEL[k], 'string');
    assert.ok(STATE_LABEL[k].length > 0, `${k} 的文案不能为空`);
  }
  // 抽查几条：文案是对外契约
  assert.equal(STATE_LABEL.A1, '已同步');
  assert.equal(STATE_LABEL.A4, '双方已修改·可自动合并');
  assert.equal(STATE_LABEL.A5, '双方已修改·待裁决');
  assert.equal(STATE_LABEL.A10, '双方均已删除');
  assert.equal(STATE_LABEL.IGNORED, '已忽略');
});

await step('NEEDS_DECISION_STATES 与 STATE_RANK 内容正确', () => {
  assert.deepEqual([...NEEDS_DECISION_STATES], ['A5', 'A8', 'A9', 'A11', 'A12', 'A13']);
  assert.deepEqual(
    { ...STATE_RANK },
    { A5: 0, A8: 0, A9: 0, A11: 0, A12: 0, A13: 0, A4: 1, A2: 2, A6: 2, A3: 3, A7: 3, A1: 4, IGNORED: 5 },
  );
});

/* ================= 3. unitKindOf / looksBinary ================= */

await step('unitKindOf：四类各一条', () => {
  assert.equal(unitKindOf('sessions/--home-me--/session-1/session.v4.jsonl.zstd'), 'session-log');
  assert.equal(unitKindOf('storages/session_projcache/sessions/session-1.json'), 'cache');
  assert.equal(unitKindOf('workspace-repos/abc.git/HEAD'), 'binary');
  assert.equal(unitKindOf('node_modules/pkg/index.js'), 'binary');
  assert.equal(unitKindOf('notes/todo.md'), 'text');
  // 顺序：会话日志优先于其它判定
  assert.equal(unitKindOf('sessions/--a--/session-1/session.jsonl'), 'session-log');
});

await step('looksBinary：含 NUL 为真，不含为假；非 Buffer 一律为假', () => {
  assert.equal(looksBinary(Buffer.from('plain text\n', 'utf8')), false);
  assert.equal(looksBinary(Buffer.from([0x61, 0x00, 0x62])), true);
  assert.equal(looksBinary(new Uint8Array([0x61, 0x00, 0x62])), false, 'Uint8Array 不是 Buffer');
  assert.equal(looksBinary('a\u0000b'), false);
  assert.equal(looksBinary(null), false);
  // 只扫前 8192 字节：NUL 出现在更后面不算
  const late = Buffer.alloc(9000, 0x61);
  late[8500] = 0x00;
  assert.equal(looksBinary(late), false);
});

/* ================= 4. holdReasonText / 原因集合 ================= */

await step('holdReasonText：全部原因都有非空中文说明，未知原因原样返回', () => {
  for (const reason of HOLD_REASONS) {
    const text = holdReasonText(reason);
    assert.equal(typeof text, 'string');
    assert.ok(text.length > 0, `${reason} 应有说明`);
    assert.notEqual(text, reason, `${reason} 应有中文说明而不是回显自身`);
    assert.ok(/[\u4e00-\u9fa5]/.test(text), `${reason} 的说明应含中文`);
  }
  assert.equal(holdReasonText('unknown-thing'), 'unknown-thing');
  assert.equal(holdReasonText('divergent-session-history'), '会话双方均有新增内容，序列号冲突，无法安全拼接');
  assert.equal(holdReasonText('corrupt-session-log'),
    '会话日志已损坏（seq 不连续或重复），不会上传，以免把损坏同步到别的机器');
});

await step('DELETE_REASONS 是 HOLD_REASONS 的子集且恰好 4 条', () => {
  assert.deepEqual([...DELETE_REASONS], ['remote-deleted', 'delete-local', 'delete-modify', 'modify-delete']);
  for (const r of DELETE_REASONS) assert.ok(HOLD_REASONS.includes(r), `${r} 应在 HOLD_REASONS 中`);
});

/* ================= 5. 忽略规则 ================= */

await step('parseIgnoreRules：丢注释与空行、去空白、保留 ! 与结尾斜杠', () => {
  const text = [
    '# 这是注释',
    '',
    '   ',
    'dist/',
    '  *.log  ',
    '!keep.log',
    '  # 缩进的注释也算注释  ',
    'notes/secret.md',
  ].join('\n');
  assert.deepEqual(parseIgnoreRules(text), ['dist/', '*.log', '!keep.log', 'notes/secret.md']);
  assert.deepEqual(parseIgnoreRules(''), []);
  assert.deepEqual(parseIgnoreRules(null), []);
});

await step('matchIgnoreRule：锚定 / 非锚定 / 目录 / 通配', () => {
  // 非锚定：任意层级
  assert.equal(matchIgnoreRule('a/b/c.log', '*.log'), true);
  assert.equal(matchIgnoreRule('c.log', '*.log'), true);
  assert.equal(matchIgnoreRule('c.txt', '*.log'), false);
  // 目录（尾斜杠）：目录本身与后代
  assert.equal(matchIgnoreRule('dist/x/y.js', 'dist/'), true);
  assert.equal(matchIgnoreRule('a/dist/y.js', 'dist/'), true);
  assert.equal(matchIgnoreRule('redist/x.js', 'dist/'), false);
  // 含 `/` 锚定根
  assert.equal(matchIgnoreRule('foo/bar.txt', 'foo/bar.txt'), true);
  assert.equal(matchIgnoreRule('a/foo/bar.txt', 'foo/bar.txt'), false);
  assert.equal(matchIgnoreRule('a/foo/bar.txt', '**/foo/bar.txt'), true);
  // 前导 `/` 锚定根
  assert.equal(matchIgnoreRule('build/out.js', '/build'), true);
  assert.equal(matchIgnoreRule('a/build/out.js', '/build'), false);
  // `!` 被剥掉（取反语义由 matchIgnoreRules 处理）
  assert.equal(matchIgnoreRule('dist/keep.md', '!dist/keep.md'), true);
  assert.equal(matchIgnoreRule('anything', '# 注释'), false);
});

await step('matchIgnoreRules：最后命中的规则生效（! 取消忽略）', () => {
  const rules = ['dist/', '!dist/keep.md'];
  assert.equal(matchIgnoreRules('dist/keep.md', rules), false, '! 例外应把它放回来');
  assert.equal(matchIgnoreRules('dist/other.md', rules), true);
  // `!` 排在被覆盖规则之前 → 无效，仍然后来者说了算
  assert.equal(matchIgnoreRules('dist/keep.md', ['!dist/keep.md', 'dist/']), true);
  // 别名与单条规则字符串都可用
  assert.equal(matchIgnore('dist/x', 'dist/'), true);
  assert.equal(matchIgnore('notes/a.md', []), false);
});

await step('mergeIgnoreRules：配置规则在前、忽略文件规则在后', () => {
  assert.deepEqual(
    mergeIgnoreRules({ configRules: ['*.log', 'build/'], fileRules: ['!keep.log'] }),
    ['*.log', 'build/', '!keep.log'],
  );
  // 文件规则在后 → 可以用 ! 覆盖配置
  const merged = mergeIgnoreRules({ configRules: ['secrets/'], fileRules: ['!secrets/README.md'] });
  assert.equal(matchIgnoreRules('secrets/README.md', merged), false);
  // 忽略文件里的注释/空行同样被丢弃
  assert.deepEqual(mergeIgnoreRules({ configRules: [], fileRules: '# c\n\nnode_modules/' }), ['node_modules/']);
});

await step('isMutedPath：未裁决路径静音；被忽略会话的日志与投影缓存都静音', () => {
  const pendingPaths = new Set(['a/b.txt']);
  assert.equal(isMutedPath('a/b.txt', { pendingPaths }), true, '未裁决冲突的路径一律静音');
  assert.equal(isMutedPath('a/other.txt', { pendingPaths }), false);

  const rel = 'sessions/--home-me--/session-abc/session.v4.jsonl.zstd';
  const cache = 'storages/session_projcache/sessions/session-abc.json';
  const ignoredSessions = new Set(['session-abc']);
  assert.equal(isMutedPath(rel, { ignoredSessions }), true, '被忽略会话的日志静音');
  assert.equal(isMutedPath(cache, { ignoredSessions }), true, '投影缓存跟随它服务的那份会话');
  assert.equal(isMutedPath(rel, { ignoredSessions: new Set(['session-other']) }), false);
  // 数组形式的忽略清单也接受（适配器可能直接给 ignore.json 里的数组）
  assert.equal(isMutedPath(rel, { ignoredSessions: ['session-abc'] }), true);
  // 反斜杠与 ./ 前缀先归一化
  assert.equal(isMutedPath('.\\a\\b.txt', { pendingPaths }), true);
  assert.equal(isMutedPath('notes/a.md', {}), false);
});

/* ================= 6. 裁决记忆 ================= */

await step('decisionKey：repo:path 的拼法（兼容已有记忆）', () => {
  assert.equal(decisionKey('main', 'sessions/a/session-1/session.v4.jsonl.zstd'),
    'main:sessions/a/session-1/session.v4.jsonl.zstd');
  assert.equal(decisionKey('ws:abc', 'src/index.js'), 'ws:abc:src/index.js');
});

await step('isDeleteReason / rememberedChoice', () => {
  assert.equal(isDeleteReason('remote-deleted'), true);
  assert.equal(isDeleteReason('text-overlap'), false);

  const decisions = {
    'main:a/b.txt': { choice: 'delete', at: 1 },
    'main:c/d.txt': { choice: 'keep', at: 2 },
    'main:e/f.txt': { choice: 'local', at: 3 },   // 旧版本/别处写入的脏值
    'main:g/h.txt': { choice: '', at: 4 },        // 空 choice 视为没有记忆
  };
  assert.equal(rememberedChoice(decisions, 'main', 'a/b.txt'), 'delete');
  assert.equal(rememberedChoice(decisions, 'main', 'c/d.txt'), 'keep');
  assert.equal(rememberedChoice(decisions, 'main', 'e/f.txt'), 'keep', '非 delete 一律按保持现状');
  assert.equal(rememberedChoice(decisions, 'main', 'g/h.txt'), null);
  assert.equal(rememberedChoice(decisions, 'main', 'none.txt'), null);
  assert.equal(rememberedChoice(null, 'main', 'a/b.txt'), null);
  // Map 形式（plan.js 的 snapshot.decisions 是 Map）同样可用
  const asMap = new Map(Object.entries(decisions));
  assert.equal(rememberedChoice(asMap, 'main', 'a/b.txt'), 'delete');
});

await step('shouldAskDelete：任何非 delete 的既有决定都算"已回答"，不再追问', () => {
  assert.equal(shouldAskDelete({}, 'main', 'a/b.txt'), true, '没有记忆 → 要问');
  assert.equal(shouldAskDelete({ 'main:a/b.txt': { choice: 'delete' } }, 'main', 'a/b.txt'), false);
  assert.equal(shouldAskDelete({ 'main:a/b.txt': { choice: 'keep' } }, 'main', 'a/b.txt'), false);
  // 关键细节：脏值也算已回答 —— 否则同一条删除会被永远重复追问
  assert.equal(shouldAskDelete({ 'main:a/b.txt': { choice: 'local' } }, 'main', 'a/b.txt'), false);
  assert.equal(shouldAskDelete({ 'main:a/b.txt': { choice: 'both' } }, 'main', 'a/b.txt'), false);
  // 另一个仓库的同一路径不串味
  assert.equal(shouldAskDelete({ 'ws:x:a/b.txt': { choice: 'keep' } }, 'main', 'a/b.txt'), true);
});

await step('applyDecision：不可变更新，空 choice 表示删除记忆', () => {
  const before = { 'main:a/b.txt': { choice: 'keep', at: 1 } };
  const snapshot = JSON.parse(JSON.stringify(before));

  const after = applyDecision(before, 'main', 'c/d.txt', 'delete', 1791000000000);
  assert.notEqual(after, before, '必须返回新对象');
  assert.deepEqual(before, snapshot, '不得原地修改入参');
  assert.deepEqual(after['main:c/d.txt'], { choice: 'delete', at: 1791000000000 });
  assert.deepEqual(after['main:a/b.txt'], { choice: 'keep', at: 1 }, '其它键原样保留');

  // choice 为空 → 删掉该键（用于"重新纳入同步"）
  const cleared = applyDecision(after, 'main', 'c/d.txt', null, 2);
  assert.equal('main:c/d.txt' in cleared, false);
  assert.equal('main:c/d.txt' in after, true, '原对象不受影响');

  // at 不传时落 null（domain 不读时钟）
  assert.deepEqual(applyDecision({}, 'main', 'x', 'keep')['main:x'], { choice: 'keep', at: null });
});

/* ================= 7. 路径解析 ================= */

await step('basename：两种分隔符都不依赖 node:path', () => {
  assert.equal(basename('/home/alice/work'), 'work');
  assert.equal(basename('/home/alice/work/'), 'work');
  assert.equal(basename('C:\\Users\\alice\\work'), 'work');
  assert.equal(basename('single'), 'single');
  assert.equal(basename(''), '');
});

await step('resolveWorkspacePath：五种 source 各一条', () => {
  const yes = () => true;
  const no = () => false;

  // 1) override（本机覆盖优先于一切）
  assert.deepEqual(
    resolveWorkspacePath({ path: '/home/alice/proj' }, { override: '  /custom/proj  ', workspaceBase: '/data/ws', exists: yes }),
    { path: '/custom/proj', source: 'override' },
  );

  // 2) workspaceBase（拼 basename，优先于记录路径）
  assert.deepEqual(
    resolveWorkspacePath({ path: '/home/alice/proj' }, { workspaceBase: '/data/ws', exists: yes }),
    { path: '/data/ws/proj', source: 'base' },
  );

  // 3) recorded（登记路径在本机存在）
  assert.deepEqual(
    resolveWorkspacePath({ path: '/home/alice/proj' }, { home: '/home/bob', exists: yes }),
    { path: '/home/alice/proj', source: 'recorded' },
  );

  // 4) remapped（换机器、用户名不同）
  assert.deepEqual(
    resolveWorkspacePath({ path: '/home/alice/work' }, { home: '/home/bob', exists: no }),
    { path: '/home/bob/work', source: 'remapped', recorded: '/home/alice/work' },
  );

  // 5) none（登记表里没有路径）
  assert.deepEqual(resolveWorkspacePath({ path: '' }, { exists: no }), { path: null, source: 'none' });
});

await step('resolveWorkspacePath：认不出来时回退原路径；/root 也能重映射', () => {
  // 既不存在、又不在可识别的主目录前缀里 → 原样返回，让上层报"路径不存在"
  assert.deepEqual(
    resolveWorkspacePath({ path: '/opt/tools/proj' }, { home: '/home/bob', exists: () => false }),
    { path: '/opt/tools/proj', source: 'recorded' },
  );
  assert.deepEqual(
    resolveWorkspacePath({ path: '/root/work' }, { home: '/home/bob', exists: () => false }),
    { path: '/home/bob/work', source: 'remapped', recorded: '/root/work' },
  );
  // home 没注入时不做重映射（domain 不读 os.homedir()）
  assert.equal(
    resolveWorkspacePath({ path: '/home/alice/work' }, { exists: () => false }).source,
    'recorded',
  );
});

/* ================= 8. 与 shared 的再导出保持一致 ================= */

await step('unit.js / paths.js 的再导出指向 shared 的同一份实现', () => {
  assert.equal(isSessionLogPath('sessions/--a--/session-1/session.v4.jsonl.zstd'), true);
  assert.equal(isSessionLogPath('notes/a.md'), false);
  assert.equal(isRegenerableCache('storages/session_projcache/sessions/x.json'), true);
  assert.equal(sessionIdOfPath('sessions/--a--/session-xyz/session.v4.jsonl.zstd'), 'session-xyz');
  assert.equal(sessionCacheIdOf('storages/session_projcache/sessions/session-xyz.json'), 'session-xyz');
  assert.equal(shortId('session-1a2b3c4d-5e6f'), '1a2b3c4d');
  assert.equal(remapHomePrefix('/home/alice/work', '/home/bob'), '/home/bob/work');
  assert.equal(sessionSlugFromCwd('/home/me/实验报告'), '--home-me-~5B9E~9A8C~62A5~544A--');
});

finish();
