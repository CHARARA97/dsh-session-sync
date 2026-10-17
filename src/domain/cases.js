/**
 * 用例登记表 —— **同步域里所有"情形"的唯一目录**。
 *
 * 为什么要有这个文件：同一个情形（例如「远端删了、本机又改了」）以前被独立解释了四次
 * ——`merge-policy`（动作）、`pull-side`（取回侧）、`delivery-side`（推送侧）、
 * `client`（文案与选项）。于是出现了三种真实后果：
 *   1. 同一原因在服务端与客户端的文案已经漂了（11 个里只有 4 个一致）；
 *   2. 两个原因（`json-invalid-after-merge` / `merge-file-failed`）在两边都没有文案，
 *      界面直接显示英文代号；
 *   3. **数据丢失**：推送侧对删除类原因用 `else` 兜底，`modify-delete` 收到 `local`
 *      会走「接受删除」，把本机文件删掉 —— 而取回侧对同一输入的行为是"保留本机"。
 *
 * 现在的约定：
 *   - 每个情形有**永久 code**（`CC-xx`）。日志、待裁决记录、测试与 bug 报告都用它，
 *     `grep CC-10` 就能从现象直达唯一处置点。
 *   - 每个情形在这里声明：界面文案、过程日志文案、**可用的裁决**、每个裁决的**语义效果**。
 *   - 选项由这里派生（客户端不再拥有第二份分类学）。
 *   - 入口处的 `assertChoice` 用它校验，非法组合在**动任何文件之前**被拒绝。
 *
 * 新增一种情形 = 只改这个文件 + 在两侧各实现一个 effect（若引入新 effect 才需要改侧）。
 */
import { STATE_LABEL, NEEDS_DECISION_STATES, STATE_RANK } from './classify.js';

/* ================= 裁决选择 ================= */

/**
 * 五种裁决选择的**唯一声明处**。
 * HTTP 校验、agent 工具的参数枚举、客户端按钮文案都从这里派生。
 */
export const DECISIONS = Object.freeze({
  local: '保留本机',
  remote: '采用远端',
  both: '两边都留',
  delete: '删除',
  keep: '保留',
});

export const DECISION_VALUES = Object.freeze(Object.keys(DECISIONS));

/* ================= 裁决的语义效果 ================= */

/**
 * 一个裁决落地后**到底发生什么**。两侧各自实现这 6 种效果，但含义只在这里定义。
 *
 * | effect | 推送侧（本机 → main） | 取回侧（main → 本机） |
 * | --- | --- | --- |
 * | `keep-local` | 把本机版本交付上去 | 保留本机版本 |
 * | `take-remote` | 交付树保留 main | 把 main 的版本写到本机 |
 * | `both` | 交付本机，同时把 main 的版本另存 | 保留本机，同时把远端版本另存 |
 * | `push-delete` | 交付一个删除 | 记下决定，删除在下次推送交付 |
 * | `keep-deleted-local` | 什么都不做（本机保持已删除） | 记下决定，本机保持已删除 |
 * | `accept-delete` | 交付树保留 main（即已删除） | 本机也删除 |
 */
export const EFFECTS = Object.freeze({
  /** 本机这一版成为结果（推送：交付本机版本；取回：保留本机文件） */
  KEEP_LOCAL: 'keep-local',
  /** 远端那一版成为结果（推送：交付树保留 main；取回：把 main 的版本写到本机） */
  TAKE_REMOTE: 'take-remote',
  /** 两边都留：本机版本生效，同时把远端版本另存 */
  BOTH: 'both',
  /** 把本机的删除交付到远端（取回侧只记决定，删除留到下次推送） */
  PUSH_DELETE: 'push-delete',
  /** 远端删除生效：推送侧交付树保留 main 的删除；取回侧本机也删掉 */
  ACCEPT_DELETE: 'accept-delete',
  /**
   * 双方都保持现状，只把决定记下来。
   * 覆盖 `delete-local + 保留`（本机继续不含该文件、远端不动）与
   * `remote-deleted + 保留`（本机留着文件、但不重新上传）。
   * 这一条曾经被误当成 `keep-local`，那样会把本机文件重新推回远端。
   */
  KEEP_AS_IS: 'keep-as-is',
});

const EFFECT_VALUES = new Set(Object.values(EFFECTS));

/** 内容类冲突的三个选项（含"两边都留"） */
const CONTENT_OPTIONS = Object.freeze([
  { value: 'local', label: DECISIONS.local, effect: EFFECTS.KEEP_LOCAL },
  { value: 'remote', label: DECISIONS.remote, effect: EFFECTS.TAKE_REMOTE },
  { value: 'both', label: DECISIONS.both, effect: EFFECTS.BOTH },
]);

/** 删除类的两种选择；同一个词在不同情形下含义不同，所以每个情形各自给文案 */
const deleteOption = (value, label, effect) => ({ value, label, effect });

/* ================= 情形登记表 ================= */

/**
 * @typedef {object} ConflictCase
 * @property {string} code         永久代号，`CC-01` 起
 * @property {'content'|'corrupt'|'delete'} family
 * @property {string} label        界面文案（短、给用户看）
 * @property {string} logText      过程日志文案（长、给排查看）
 * @property {Array<{value:string,label:string,effect:string}>} options
 */

/** @type {Record<string, ConflictCase>} */
export const CONFLICT_CASES = Object.freeze({
  /* ---------- 内容类：两边都改，能在内容层尝试合并，合不动就停 ---------- */
  'divergent-session-history': {
    code: 'CC-01',
    family: 'content',
    label: '会话双方均有新增内容，无法拼接',
    logText: '会话双方均有新增内容，序列号冲突，无法安全拼接',
    options: CONTENT_OPTIONS,
  },
  'header-mismatch': {
    code: 'CC-02',
    family: 'content',
    label: '会话表头不一致',
    logText: '会话表头不一致（cwd / agentPreset 等不同，两份历史不能混成一份）',
    options: CONTENT_OPTIONS,
  },
  unreadable: {
    code: 'CC-03',
    family: 'corrupt',
    label: '会话日志无法解析',
    logText: '会话日志无法解析',
    options: CONTENT_OPTIONS,
  },
  'corrupt-session-log': {
    code: 'CC-04',
    family: 'corrupt',
    label: '会话日志已损坏（seq 不连续或重复）',
    logText: '会话日志已损坏（seq 不连续或重复），不会上传，以免把损坏同步到别的机器',
    options: CONTENT_OPTIONS,
  },
  'text-overlap': {
    code: 'CC-05',
    family: 'content',
    label: '文件双方修改同一位置',
    logText: '文件双方修改同一位置',
    options: CONTENT_OPTIONS,
  },
  'binary-both-changed': {
    code: 'CC-06',
    family: 'content',
    label: '二进制文件双方均已修改',
    logText: '二进制文件双方均已修改',
    options: CONTENT_OPTIONS,
  },
  'no-common-base': {
    code: 'CC-07',
    family: 'content',
    label: '无共同历史，无法判定改动来源',
    logText: '无共同历史，无法判定改动来源',
    options: CONTENT_OPTIONS,
  },
  // 下面两个是"内容层合并失败"，以前在两端都没有文案（界面直接显示英文代号）
  'json-invalid-after-merge': {
    code: 'CC-08',
    family: 'content',
    label: '自动合并的结果不是合法 JSON',
    logText: '文本三方合并的结果不是合法 JSON，已放弃这次自动合并',
    options: CONTENT_OPTIONS,
  },
  'merge-file-failed': {
    code: 'CC-09',
    family: 'content',
    label: '自动合并失败',
    logText: 'git merge-file 执行失败，无法自动合并',
    options: CONTENT_OPTIONS,
  },

  /* ---------- 删除类：删除绝不自动传播，必须人裁决 ---------- */
  'delete-local': {
    code: 'CC-10',
    family: 'delete',
    // A9（本机删除、远端未改）只可能在**推送侧**被发现；
    // 早期版本的待裁决记录没有 side 字段，靠这条推断，否则它会被送进取回侧。
    sideHint: 'delivery',
    label: '本机已删除，远端未修改',
    logText: '本机已删除、远端未修改；删除不会自动传播',
    options: [
      deleteOption('delete', '同步删除到远端', EFFECTS.PUSH_DELETE),
      deleteOption('keep', '仅本机删除', EFFECTS.KEEP_AS_IS),
    ],
  },
  'remote-deleted': {
    code: 'CC-11',
    family: 'delete',
    label: '远端已删除，本机未修改',
    logText: '远端已删除、本机未修改；删除不会自动生效',
    options: [
      deleteOption('delete', '本机同时删除', EFFECTS.ACCEPT_DELETE),
      deleteOption('keep', '本机保留', EFFECTS.KEEP_AS_IS),
    ],
  },
  'delete-modify': {
    code: 'CC-12',
    family: 'delete',
    label: '本机已删除，远端已修改',
    logText: '本机已删除、远端已修改',
    options: [
      deleteOption('delete', '保留删除', EFFECTS.PUSH_DELETE),
      deleteOption('keep', '采用远端版本', EFFECTS.TAKE_REMOTE),
    ],
  },
  'modify-delete': {
    code: 'CC-13',
    family: 'delete',
    label: '远端已删除，本机已修改',
    logText: '远端已删除、本机已修改',
    options: [
      deleteOption('delete', '接受删除', EFFECTS.ACCEPT_DELETE),
      deleteOption('keep', '保留本机版本', EFFECTS.KEEP_LOCAL),
    ],
  },
});

/**
 * 发现一个冲突时的**默认动作**：一律停手等裁决。
 *
 * 全工程只有这一个默认值 —— 没有"内容冲突默认取本机"这种隐式规则。
 * 唯一的自动裁决例外是会话投影缓存（派生数据，见 `merge-policy` 的 `cache-ours`），
 * 它压根不会变成冲突。
 */
export const DEFAULT_ON_CONFLICT = 'hold';

/** 所有情形代号 **/
export const CONFLICT_REASONS = Object.freeze(Object.keys(CONFLICT_CASES));

/** 删除类情形（删除不自动传播，裁决只有"删除/保留"两选） */
export const DELETE_REASONS = Object.freeze(
  CONFLICT_REASONS.filter((r) => CONFLICT_CASES[r].family === 'delete'),
);

/** 需要"先修再裁决"的情形（界面优先给「预览修复」） */
export const REPAIRABLE_REASONS = Object.freeze(
  CONFLICT_REASONS.filter((r) => CONFLICT_CASES[r].family === 'corrupt'),
);

/* ================= 派生查询 ================= */

export function isKnownCase(reason) {
  return Object.hasOwn(CONFLICT_CASES, String(reason ?? ''));
}

/** 情形代号（未知情形返回 null，便于日志里显式标注） */
export function caseCode(reason) {
  return CONFLICT_CASES[reason]?.code ?? null;
}

/** 界面文案；未知情形返回原文（绝不吞掉信息） */
export function caseLabel(reason) {
  return CONFLICT_CASES[reason]?.label ?? String(reason ?? '');
}

/** 过程日志文案；未知情形返回原文 */
export function caseLogText(reason) {
  return CONFLICT_CASES[reason]?.logText ?? String(reason ?? '');
}

/** 某个情形可用的裁决（含文案与效果）；未知情形退回内容类三选一 */
export function optionsFor(reason) {
  return CONFLICT_CASES[reason]?.options ?? CONTENT_OPTIONS;
}

/**
 * 这个情形默认在哪一侧产生：`'delivery'`（推送）或 `'pull'`（取回）。
 * 只用于兼容"早期记录没有 side 字段"的情况 —— 不是运行时的判定。
 */
export function defaultSide(reason) {
  return CONFLICT_CASES[reason]?.sideHint || 'pull';
}

export function isDeleteReason(reason) {
  return CONFLICT_CASES[reason]?.family === 'delete';
}

export function isRepairableReason(reason) {
  return CONFLICT_CASES[reason]?.family === 'corrupt';
}

/** 这个 (情形, 裁决) 组合合法吗？ */
export function isValidChoice(reason, choice) {
  return optionsFor(reason).some((o) => o.value === choice);
}

/**
 * 一个合法组合的语义效果。
 * @returns {string|null} `EFFECTS.*`；非法组合返回 null
 */
export function effectOf(reason, choice) {
  return optionsFor(reason).find((o) => o.value === choice)?.effect ?? null;
}

/**
 * 入口校验：非法组合必须在**动任何文件之前**被拒绝。
 * @throws {Error} 带稳定代号，便于从报错直达登记表
 */
export function assertChoice(reason, choice) {
  if (!isKnownCase(reason)) {
    throw new Error(`未知的冲突情形「${reason}」：没有在 src/domain/cases.js 登记。`);
  }
  if (!isValidChoice(reason, choice)) {
    const c = CONFLICT_CASES[reason];
    const allowed = c.options.map((o) => o.value).join(' / ');
    throw new Error(
      `${c.code}「${c.label}」不支持裁决「${choice}」：可选 ${allowed}。`,
    );
  }
  return effectOf(reason, choice);
}

/* ================= 其它情形目录 =================
 * 这些族的定义本来就单点（在各自的模块里），这里只做**目录**：
 * 对外通过 `CASE_FAMILIES` / `familiesOf()` 查询，不鼓励直接引用具体族，
 * 以免又多出一条"某处硬编码了一个状态名"的路径。
 */

/**
 * 单元状态（规格表 A）。定义本来就在 `classify.js`，这里 re-export 是为了让
 * "所有情形去哪查"只有一个入口。
 */
export { STATE_LABEL, NEEDS_DECISION_STATES, STATE_RANK };

/** 单元类型（会话日志 / 派生缓存 / 文本 / 二进制） */
const UNIT_KINDS = Object.freeze(['session-log', 'cache', 'text', 'binary']);

/** 会话日志写入的四种结果（`session-guard.classifySessionWrite`） */
const SESSION_WRITE_MODES = Object.freeze(['same', 'write', 'keep-disk', 'conflict']);

/** 会话日志合并的六种结果（`session-log.mergeSessionLog`） */
const MERGE_OUTCOMES = Object.freeze([
  'equal', 'ours', 'theirs', 'divergent', 'header-mismatch', 'unreadable',
]);

/** 会话日志校验问题的五种原因（`session-log.validateSessionLog`） */
const VALIDATION_PROBLEMS = Object.freeze([
  'empty', 'missing-seq', 'gap', 'rewind', 'unreadable',
]);

/** 写后复核的结果（`session-guard.verifyAfterWrite`）：`ok` 之外的三种拒绝原因 */
const WRITE_VERIFY_RESULTS = Object.freeze(['shorter', 'invalid', 'unreadable']);

/**
 * 一次操作的"发起来源"（`RunState.reason`）。
 * 它在日志与 summary 里出现，但**不是**冲突情形，单独归一族以免混淆。
 */
const RUN_SOURCES = Object.freeze(['web', 'agent-tool', 'resolve-conflicts', 'test']);

export { EFFECT_VALUES };

/** 仓库/历史层面的情形（`readSnapshot` 与各用例的 early return） */
const REPO_STATES = Object.freeze([
  'no-remote', // 远端还没有这条分支
  'no-local',  // 本机还没有任何提交
  'unrelated', // 两边没有共同历史
  'empty',     // 范围内没有任何改动
  'uptodate',  // 本机与远端一致
]);

/** 所有已登记的"情形族"，键是族名，值是字面量集合 */
export const CASE_FAMILIES = Object.freeze({
  conflict: CONFLICT_REASONS,
  repoState: REPO_STATES,
  unitState: Object.keys(STATE_LABEL),
  unitKind: UNIT_KINDS,
  sessionWrite: SESSION_WRITE_MODES,
  mergeOutcome: MERGE_OUTCOMES,
  validationProblem: VALIDATION_PROBLEMS,
  writeVerify: WRITE_VERIFY_RESULTS,
  runSource: RUN_SOURCES,
});

/** 某个字面量属于哪一族（可能是多族，例如 unreadable） */
export function familiesOf(value) {
  const v = String(value ?? '');
  return Object.entries(CASE_FAMILIES)
    .filter(([, list]) => list.includes(v))
    .map(([name]) => name);
}
