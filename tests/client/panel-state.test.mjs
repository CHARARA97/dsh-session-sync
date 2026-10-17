/**
 * 面板纯逻辑的单元测试 —— **完全不碰 React**。
 *
 * 这是把 28 个 useState 收敛成「一个状态对象 + 纯 reducer + 纯选择器」的直接收益：
 * 状态迁移和「一键全部设为」的计数可以脱离宿主、脱离渲染器直接验证。
 * （渲染层面的验证在 tests/client/render.test.mjs，需要最小的 React 替身。）
 *
 * 运行：node tests/client/panel-state.test.mjs
 */
import assert from 'node:assert/strict';
import {
  createInitialPanelState,
  panelReducer,
  panelSet,
  selectFilteredSessions,
  selectTargetWorkspaces,
  selectFilteredUnits,
  selectCounts,
  selectBulkChoices,
  selectRunResult,
  selectProgressLabel,
  workspaceName,
  countSubagents,
  countArchived,
  selectArchiveOptions,
} from '../../src/interfaces/client/state/panel-state.js';

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(['ok', name]);
    process.stdout.write(`  ✓ ${name}\n`);
  } catch (err) {
    results.push(['fail', name, err]);
    process.stdout.write(`  ✗ ${name}\n    ${err && err.message}\n`);
  }
}

const conflict = (id, reason) => ({ id, reason });

async function main() {
  await step('初始状态：字段齐全，且每次都是新对象', () => {
    const a = createInitialPanelState();
    const b = createInitialPanelState();
    assert.notEqual(a, b);
    for (const k of ['status', 'sessions', 'workspaces', 'direction', 'scope', 'selected', 'pending', 'decisions', 'units', 'ignore', 'showCfg']) {
      assert.ok(Object.prototype.hasOwnProperty.call(a, k), `缺少字段 ${k}`);
    }
    assert.equal(a.direction, 'push');
    assert.equal(a.scope, 'all');
    assert.equal(a.unitFilter, 'todo');
    assert.equal(a.showSidebar, true);
    assert.equal(createInitialPanelState({ showSidebar: false }).showSidebar, false);
  });

  await step('panelReducer：set / 函数式 set / 同值不改引用 / 未知字段报错', () => {
    const s0 = createInitialPanelState();
    const s1 = panelReducer(s0, panelSet('direction', 'pull'));
    assert.equal(s1.direction, 'pull');
    assert.equal(s0.direction, 'push', '不能原地改旧状态');
    assert.notEqual(s1, s0);

    const s2 = panelReducer(s1, panelSet('entries', (prev) => prev.concat([{ n: 1 }])));
    assert.deepEqual(s2.entries, [{ n: 1 }]);

    assert.equal(panelReducer(s1, panelSet('direction', 'pull')), s1, '同值应当返回原引用');
    assert.equal(panelReducer(s0, { type: 'nope' }), s0, '未知 action 原样返回');
    assert.throws(() => panelReducer(s0, panelSet('typoField', 1)), /未知字段/);
  });

  await step('panelReducer：裁决选择可以按 id 累加（函数式更新）', () => {
    let s = createInitialPanelState();
    s = panelReducer(s, panelSet('decisions', (prev) => ({ ...prev, a: 'local' })));
    s = panelReducer(s, panelSet('decisions', (prev) => ({ ...prev, b: 'remote' })));
    assert.deepEqual(s.decisions, { a: 'local', b: 'remote' });
  });

  await step('会话过滤：按标题 / 目录 / id，大小写无关', () => {
    const s = createInitialPanelState();
    s.sessions = [
      { id: 'session-1', title: '重构计划', cwd: '/home/alice/proj' },
      { id: 'session-2', title: 'other', cwd: '/home/bob/PROJ' },
    ];
    assert.equal(selectFilteredSessions(s).length, 2);

    s.query = 'refactor';
    assert.equal(selectFilteredSessions(s).length, 0);

    s.query = '重构';
    assert.deepEqual(selectFilteredSessions(s).map((x) => x.id), ['session-1']);

    s.query = 'proj';
    assert.deepEqual(selectFilteredSessions(s).map((x) => x.id), ['session-1', 'session-2']);

    s.query = 'SESSION-2';
    assert.deepEqual(selectFilteredSessions(s).map((x) => x.id), ['session-2']);
  });

  await step('工作区名：命中标题 / 退化到 id 前 8 位 / 未分组', () => {
    const ws = [{ id: 'ws-1', title: 'proj' }];
    assert.equal(workspaceName(ws, 'ws-1'), 'proj');
    assert.equal(workspaceName(ws, 'ws-abcdef12345'), 'ws-abcde');
    assert.equal(workspaceName(ws, null), '未分组');
  });

  await step('目标工作区：范围=全部 → 全部；范围=单个 → 只留所选会话归属的', () => {
    const s = createInitialPanelState();
    s.workspaces = [{ id: 'ws-1', title: 'a' }, { id: 'ws-2', title: 'b' }];
    s.sessions = [
      { id: 's1', workspaceId: 'ws-1' },
      { id: 's2', workspaceId: null },
    ];
    assert.equal(selectTargetWorkspaces(s).length, 2);

    s.scope = 'session';
    s.selected = ['s1'];
    assert.deepEqual(selectTargetWorkspaces(s).map((w) => w.id), ['ws-1']);

    s.selected = ['s2'];
    assert.deepEqual(selectTargetWorkspaces(s), [], '无归属的会话不涉及工作区');
  });

  await step('条目过滤：默认隐藏 A1，all 显示全部', () => {
    const s = createInitialPanelState();
    s.units = [{ state: 'A1' }, { state: 'A5' }, { state: 'IGNORED' }];
    assert.deepEqual(selectFilteredUnits(s).map((u) => u.state), ['A5', 'IGNORED']);
    s.unitFilter = 'all';
    assert.equal(selectFilteredUnits(s).length, 3);
  });

  await step('计数：待裁决 / 已选 / 需要裁决 / 与远端不同（IGNORED 不算）', () => {
    const s = createInitialPanelState();
    s.units = [
      { state: 'A5', needsDecision: true },
      { state: 'A1', needsDecision: false },
      { state: 'IGNORED', needsDecision: false },
      { state: 'A2', needsDecision: false },
    ];
    s.pending = [{ conflicts: [{ id: 'c1' }, { id: 'c2' }] }, { conflicts: [{ id: 'c3' }] }];
    s.decisions = { c1: 'local', c3: 'delete' };
    const c = selectCounts(s);
    assert.equal(c.decisionCount, 1);
    assert.equal(c.diffCount, 2, 'A1 与 IGNORED 都不计');
    assert.equal(c.conflictCount, 3);
    assert.equal(c.chosenCount, 2);
  });

  await step('一键全部设为：只统计支持该选项的冲突', () => {
    const s = createInitialPanelState();
    s.pending = [{
      conflicts: [
        conflict('c1', 'divergent-session-history'),
        conflict('c2', 'text-overlap'),
        conflict('c3', 'corrupt-session-log'),
        conflict('c4', 'delete-local'),
      ],
    }];
    const bulk = Object.fromEntries(selectBulkChoices(s).map((o) => [o.value, o.n]));
    assert.deepEqual(bulk, { local: 3, remote: 3, both: 3, delete: 1, keep: 1 });
    const labels = Object.fromEntries(selectBulkChoices(s).map((o) => [o.value, o.label]));
    assert.equal(labels.delete, '删除');
  });

  await step('选择器：上次结果与过程标题', () => {
    const s = createInitialPanelState();
    assert.equal(selectRunResult(s), null);
    assert.equal(selectProgressLabel(s), '过程（未执行）');
    s.entries = [{ n: 1 }];
    assert.equal(selectProgressLabel(s), '过程');
    s.running = true;
    assert.equal(selectProgressLabel(s), '过程（进行中）');
    s.runSummary = { result: { pushed: [{ repo: 'main' }] } };
    assert.deepEqual(selectRunResult(s), { pushed: [{ repo: 'main' }] });
  });

  await step('会话选择：子代理默认不显示，打开开关后才参与（搜索行为不变）', () => {
    const sessions = [
      { id: 'a', title: '插件架构梳理', cwd: '/w', isSubagent: false },
      { id: 'b', title: 'You are implementing a Chrome extension', cwd: '/w', isSubagent: true },
      { id: 'c', title: '另一个主会话', cwd: '/w', isSubagent: false },
    ];
    const base = { sessions, query: '', showSubagents: false };

    assert.deepEqual(selectFilteredSessions(base).map((x) => x.id), ['a', 'c'], '默认应隐藏子代理');
    assert.deepEqual(
      selectFilteredSessions({ ...base, showSubagents: true }).map((x) => x.id),
      ['a', 'b', 'c'], '打开开关后应全部可见');

    // 搜索叠加在开关之上，两者互不干扰
    assert.deepEqual(selectFilteredSessions({ ...base, query: '架构' }).map((x) => x.id), ['a']);
    assert.deepEqual(
      selectFilteredSessions({ ...base, showSubagents: true, query: 'Chrome' }).map((x) => x.id),
      ['b'], '打开开关后应能搜到子代理');

    // 开关上的计数不受搜索影响
    assert.equal(countSubagents(sessions), 1);
    assert.equal(countSubagents([]), 0);
  });

  await step('会话选择：归档三选一，且与子代理开关、搜索正交', () => {
    const sessions = [
      { id: 'a', title: '活跃主会话', isSubagent: false, archived: false },
      { id: 'b', title: '已归档主会话', isSubagent: false, archived: true },
      { id: 'c', title: '子代理任务', isSubagent: true, archived: false },
    ];
    const ids = (state) => selectFilteredSessions({ sessions, query: '', showSubagents: false, ...state }).map((x) => x.id);

    assert.deepEqual(ids({ archiveFilter: 'hide' }), ['a'], '默认隐藏已归档');
    assert.deepEqual(ids({ archiveFilter: 'all' }), ['a', 'b'], '全部对话含已归档，但仍不含子代理');
    assert.deepEqual(ids({ archiveFilter: 'only' }), ['b'], '仅显示已归档');

    // 两个维度正交：子代理全部未归档，所以开子代理开关后仍看不到归档
    assert.deepEqual(ids({ archiveFilter: 'all', showSubagents: true }), ['a', 'b', 'c']);
    assert.deepEqual(ids({ archiveFilter: 'only', showSubagents: true }), ['b']);

    // 搜索叠加在两者之上
    assert.deepEqual(ids({ archiveFilter: 'only', query: '归档' }), ['b']);

    // 计数与选项都来自同一份数据/登记表
    assert.equal(countArchived(sessions), 1);
    assert.equal(countArchived([]), 0);
    assert.deepEqual(selectArchiveOptions().map((o) => o.value), ['hide', 'all', 'only']);
    assert.ok(selectArchiveOptions().every((o) => /[\u4e00-\u9fa5]/.test(o.label)), '选项文案应是中文');
  });

  const failed = results.filter((r) => r[0] === 'fail');
  process.stdout.write(`\n${results.length - failed.length}/${results.length} 通过\n`);
  if (failed.length) {
    for (const [, name, err] of failed) process.stdout.write(`失败：${name}\n${err && err.stack}\n`);
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
