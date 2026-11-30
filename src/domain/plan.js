/**
 * 计划（plan）—— 全工程唯一策略的执行体。
 *
 * 输入：一个**已经读好的** RepoSnapshot（三棵树、忽略集、待裁决集、已记裁决）。
 * 输出：一个 SyncPlan。push / pull / 裁决 三个方向消费同一个计划形状。
 *
 *   - push：`overlays` → 临时索引 → write-tree → commit-tree(-p remote -p local)
 *   - pull：先 merge，再 `contentMerges` 写回、`caches`/`protects` 恢复、`holds` 留档登记
 *   - 裁决：把选择写进 snapshot.decisions / snapshot.forced，**重跑 buildPlan**
 *
 * 本模块自己**不做 IO**：读 blob、读本机文件、三路合并都由 deps 注入（来自适配器）。
 * 于是"推送哪些、停手哪些"这件事可以脱离 git 单测。
 */
import { ACTION, deliveryAction, retrievalAction } from './merge-policy.js';
import { decisionKey } from './decisions.js';
import { inspectSessionLog, mergeSessionLog } from './session-log.js';
import { isSuperset } from './session-guard.js';
import { looksBinary } from './unit.js';
import { mergeWorkspaceRegistry } from './registry-merge.js';

/**
 * @typedef {object} PlanDeps
 * @property {(sha:string) => Promise<Buffer|null>} readBlob   从对象库读 blob（二进制安全）
 * @property {(rel:string) => Buffer|null} readLocal           从本机磁盘读；读不到返回 null
 * @property {(rel:string, base:string, ours:string, theirs:string) => Promise<{ok:boolean,text?:string,reason?:string}>} threeWayMerge
 * @property {import('../ports/zstd-port.js').ZstdPort} zstd
 */

/** 取出该单元已记住的裁决（快照里 decisions 是 Map）。 */
function decisionFor(snapshot, unit) {
  const map = snapshot.decisions;
  if (!map) return null;
  const key = decisionKey(snapshot.repo, unit.path);
  return (typeof map.get === 'function' ? map.get(key) : map[key]) || null;
}

/** 本机这份 blob 是会话日志且格式非法时返回问题简述；合法或不是日志则 null */
async function corruptSessionLogOf(deps, sha) {
  if (!sha) return null;
  const buf = await deps.readBlob(sha);
  if (!buf) return null;
  const v = inspectSessionLog(buf, deps.zstd);
  if (v.ok) return null;
  const p = v.problems[0] || {};
  return `${p.reason || 'unreadable'}${p.line ? '@第 ' + p.line + ' 行' : ''}`;
}

/**
 * 按单元类型做内容层面的合并：会话日志走纯追加规则，文本走三路合并，二进制只能裁决。
 * @returns {Promise<{ok:true, content:Buffer} | {ok:false, reason:string, detail?:string}>}
 */
export async function mergeUnitContent(deps, unit) {
  const oursBuf = unit.ours ? await deps.readBlob(unit.ours.sha) : null;
  const theirsBuf = unit.theirs ? await deps.readBlob(unit.theirs.sha) : null;
  if (!oursBuf || !theirsBuf) return { ok: false, reason: 'unreadable' };

  if (unit.kind === 'session-log') {
    // 任何一侧已经损坏就不要再拼 —— 拼出来的东西同样打不开，而且会把损坏带走
    for (const [side, buf] of [['本机', oursBuf], ['远端', theirsBuf]]) {
      const v = inspectSessionLog(buf, deps.zstd);
      if (!v.ok) {
        const p = v.problems[0] || {};
        return {
          ok: false,
          reason: 'corrupt-session-log',
          detail: `${side} ${p.reason || 'unreadable'}${p.line ? '@第 ' + p.line + ' 行' : ''}`,
        };
      }
    }
    const m = mergeSessionLog(oursBuf, theirsBuf, deps.zstd);
    if (m.ok) return { ok: true, content: m.buf };
    return {
      ok: false,
      reason: m.reason === 'divergent' ? 'divergent-session-history' : m.reason,
    };
  }

  if (unit.kind === 'registry') {
    // 工作区登记表：按集合语义三方合并。这一步不产生"待裁决" ——
    // 「每个会话属于哪个工作区」本来就该是并集，让人去两个 JSON 之间挑一个
    // 才是错的（挑掉的那一侧就永久丢登记，DSH 侧无法补救）。
    //
    // 但**无共同历史时不做**：那时两侧登记表可能属于完全不同的仓库/机器，
    // "并集"会把互不相关的工作区混在一起。这种情况仍交由人裁决。
    if (!unit.base) return { ok: false, reason: 'no-common-base' };
    const baseBuf = await deps.readBlob(unit.base.sha);
    const m = mergeWorkspaceRegistry(
      baseBuf ? baseBuf.toString('utf8') : '',
      oursBuf.toString('utf8'),
      theirsBuf.toString('utf8'),
    );
    if (m.ok) return { ok: true, content: Buffer.from(m.text, 'utf8') };
    return { ok: false, reason: 'no-common-base', detail: m.reason };
  }

  if (unit.kind === 'text' && !looksBinary(oursBuf) && !looksBinary(theirsBuf)) {
    const baseBuf = unit.base ? await deps.readBlob(unit.base.sha) : null;
    const baseText = baseBuf ? baseBuf.toString('utf8') : '';
    const m = await deps.threeWayMerge(unit.path, baseText, oursBuf.toString('utf8'), theirsBuf.toString('utf8'));
    if (m.ok) return { ok: true, content: Buffer.from(m.text, 'utf8') };
    return { ok: false, reason: m.reason };
  }

  return { ok: false, reason: 'binary-both-changed' };
}

function emptyPlan(repo) {
  return {
    repo,
    units: [],
    overlays: [],
    holds: [],
    protects: [],
    contentMerges: [],
    caches: [],
    passthrough: [],
    notes: [],
  };
}

/**
 * 推送方向：算出交付树要叠加什么、哪些要留待裁决。
 *
 * @param {object} snapshot RepoSnapshot
 * @param {PlanDeps} deps
 * @returns {Promise<object>} SyncPlan
 */
export async function planDelivery(snapshot, deps) {
  const plan = emptyPlan(snapshot.repo);
  plan.units = snapshot.units || [];
  const overlaid = new Set();
  const heldPaths = new Set();

  for (const unit of plan.units) {
    if (unit.state === 'IGNORED') continue;

    const decision = decisionFor(snapshot, unit);
    const forced = snapshot.forced?.get?.(unit.path) ?? null;

    // 本机这份会话日志如果已经损坏（seq 断点/重复/解析不了），绝不能上传 ——
    // **连「强制用本机覆盖」也不行**：上传等于把损坏扩散到另一台机器，那边同样打不开。
    // 唯一放行的是「删除」（它只交付一个删除，不传内容）。
    if (forced !== 'delete' && unit.kind === 'session-log' && unit.ours) {
      const bad = await corruptSessionLogOf(deps, unit.ours.sha);
      if (bad) {
        plan.holds.push({ unit, reason: 'corrupt-session-log', detail: bad });
        heldPaths.add(unit.path);
        plan.notes.push({
          level: 'error',
          stage: 'deliver',
          text: `${unit.path}：本机会话日志已损坏（${bad}），不能上传；请先用「预览修复」截断，或改用「采用远端」。`,
        });
        continue;
      }
    }

    const { action, reason } = deliveryAction(unit, { decision, forced });
    switch (action) {
      case ACTION.DELETE:
        plan.overlays.push({ unit, content: null, mode: '100644' });
        overlaid.add(unit.path);
        break;

      case ACTION.OURS:
        plan.overlays.push({
          unit,
          content: await deps.readBlob(unit.ours.sha),
          mode: unit.ours.mode,
        });
        overlaid.add(unit.path);
        break;

      case ACTION.CACHE_OURS:
        // 派生数据，DSH 会重建（规格 §7.1）
        plan.notes.push({
          level: 'info',
          stage: 'unit',
          text: `${unit.path}：会话投影缓存为派生数据，采用本机版本（DSH 会重建）。`,
        });
        plan.overlays.push({
          unit,
          content: await deps.readBlob(unit.ours.sha),
          mode: unit.ours.mode,
        });
        overlaid.add(unit.path);
        break;

      case ACTION.MERGE: {
        const m = await mergeUnitContent(deps, unit);
        if (m.ok) {
          plan.overlays.push({ unit, content: m.content, mode: unit.ours.mode });
          overlaid.add(unit.path);
        } else {
          // m.reason 理论上总有值；万一没有，用登记的 no-common-base 兜底，
          // 不许出现 reason=undefined（那会让界面显示空白、日志无从检索）
          plan.holds.push({ unit, reason: m.reason || 'no-common-base', detail: m.detail });
          heldPaths.add(unit.path);
        }
        break;
      }

      case ACTION.PROTECT_HOLD:
        plan.holds.push({ unit, reason });
        heldPaths.add(unit.path);
        break;

      case ACTION.KEEP_REMOTE:
        // 交付树天然保持远端的样子，无需叠加
        break;

      default:
        // 走到这里说明「状态 → 动作」表产出了一种本方向没实现的动作。
        // 以前这里是 `default: break`，与 KEEP_REMOTE 混在一起 —— 新动作会被
        // 静默当成"保持远端"，既不报错也不留痕。现在必须显式说出来。
        plan.notes.push({
          level: 'warn',
          stage: 'deliver',
          text: `${unit.path}：动作「${action}」在推送方向没有实现，已跳过（请报此问题）。`,
        });
        break;
    }
  }

  // 最后一道保险 —— 真实事故的成因就在这一步。
  // 交付树是从 main 的树出发的；如果某轮判定认为「不需要叠加」（例如 A1 已同步，
  // 但 DSH 在快照之后又往磁盘追加了新行），交付树里就会留着远端那份更旧的日志，
  // 之后本机一次快进就会把自己的日志也截断。所以这里逐个核对：
  // 交付树里那一版但凡不是「本机现有内容的超集」，就改用本机内容交付。
  // 只处理本轮参与判定的单元 —— 被忽略/静音的路径不碰（那是用户明确的选择）。
  for (const unit of plan.units) {
    if (unit.kind !== 'session-log') continue;
    if (overlaid.has(unit.path)) continue;   // 已有明确决定
    if (heldPaths.has(unit.path)) continue;  // 已决定留在远端等裁决
    const local = deps.readLocal?.(unit.path) ?? null;
    if (!local) continue;
    const treeBuf = unit.theirs ? await deps.readBlob(unit.theirs.sha) : null;
    // 用不变量自己的判定，别在这里再手写一份"超集"的语义
    if (isSuperset(treeBuf, local, deps.zstd)) continue;  // 树里已经是超集 → 安全
    plan.overlays.push({
      unit,
      content: local,
      mode: '100644',
      safety: 'keep-newest-rows',
    });
    overlaid.add(unit.path);
    plan.notes.push({
      level: 'warn',
      stage: 'deliver',
      text: `${unit.path}：交付树里那一版比本机磁盘上的更旧，改用本机内容交付`
        + '（否则将把本机已有事件回退至远端）。',
    });
  }

  return plan;
}

/**
 * 取回方向：算出合并前要保护什么、哪些内容要合并后写回、哪些留给 git。
 *
 * @param {object} snapshot RepoSnapshot
 * @param {PlanDeps} deps
 * @returns {Promise<object>} SyncPlan
 */
export async function planRetrieval(snapshot, deps) {
  const plan = emptyPlan(snapshot.repo);
  plan.units = snapshot.units || [];

  for (const unit of plan.units) {
    const decision = decisionFor(snapshot, unit);
    const { action, reason } = retrievalAction(unit, { decision });

    switch (action) {
      case ACTION.PROTECT:
        plan.protects.push(unit.path);
        break;

      case ACTION.UNPROTECT:
        // 已有"同步删除"的记忆 → 本机也不保护，让合并把它删掉
        plan.notes.push({
          level: 'info',
          stage: 'pull',
          text: `${unit.path}：按已有决定，本机同时删除。`,
        });
        break;

      case ACTION.CACHE_OURS:
        plan.caches.push(unit.path);
        break;

      case ACTION.MERGE: {
        const m = await mergeUnitContent(deps, unit);
        if (m.ok) {
          plan.contentMerges.push({ unit, content: m.content });
        } else {
          plan.protects.push(unit.path);
          // m.reason 理论上总有值；万一没有，用登记的 no-common-base 兜底，
          // 不许出现 reason=undefined（那会让界面显示空白、日志无从检索）
          plan.holds.push({ unit, reason: m.reason || 'no-common-base', detail: m.detail });
        }
        break;
      }

      case ACTION.PROTECT_HOLD:
        plan.protects.push(unit.path);
        plan.holds.push({ unit, reason });
        break;

      case ACTION.PASSTHROUGH:
        plan.passthrough.push(unit.path);
        break;

      default:
        // 同上：取回方向没实现的动作用 passthrough 兜底，但必须留痕
        plan.notes.push({
          level: 'warn',
          stage: 'pull',
          text: `${unit.path}：动作「${action}」在取回方向没有实现，已交给 git（请报此问题）。`,
        });
        plan.passthrough.push(unit.path);
        break;
    }
  }

  return plan;
}

/**
 * 统一入口。
 * @param {object} snapshot
 * @param {'push'|'pull'} direction
 * @param {PlanDeps} deps
 */
export async function buildPlan(snapshot, direction, deps) {
  return direction === 'push'
    ? planDelivery(snapshot, deps)
    : planRetrieval(snapshot, deps);
}
