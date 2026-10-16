/**
 * 规格表 B / 表 C：**单元状态 → 动作**。
 *
 * 这是全工程唯一一处"该怎么做"的判定表。旧实现把同一套策略抄了三份
 * （推送侧 resolveUnitForDelivery、取回侧 pullAll 的大循环、裁决侧 resolveInRepo/
 * resolveDeliveryUnits），三份靠注释互相提醒，改一处忘一处就出事故。
 * 现在只有这里一份，push / pull / 裁决都读它。
 *
 * 本模块**纯函数**：不读内容、不读文件。需要在内容层面再判一次的地方
 * （A4/A8 能不能真的拼上）由 plan.js 接着做 —— 表只回答"要不要去试合并"。
 *
 * 状态记号见 docs/design-sync-model.md 表 A。注意：classifyState 只会产出
 * A1–A4、A6–A13；**A5 不会由分类器产生**，这里保留 A5 分支是为了与旧实现
 * 逐条对齐（旧代码同样保留，且只可能在兜底路径上出现）。
 */
import { DELETE_REASONS } from './unit.js';
import { decisionState } from './decisions.js';

/** 动作枚举。push / pull 是同一批动作的两种投影。 */
export const ACTION = {
  /** 用本机版本覆盖（推送：叠加进交付树） */
  OURS: 'ours',
  /** 交付一个删除 */
  DELETE: 'delete',
  /** 需要内容层面的合并尝试（会话日志纯追加 / 文本三路合并）；失败则停手 */
  MERGE: 'merge',
  /** 派生缓存：两个方向都取本机（规格 §7.1，唯一的自动裁决例外） */
  CACHE_OURS: 'cache-ours',
  /** 保留远端版本，本方向什么都不做 */
  KEEP_REMOTE: 'keep-remote',
  /** 交给 git 自己处理（取回侧：能快进/能自动合并的都归它） */
  PASSTHROUGH: 'passthrough',
  /** 取回侧：合并后必须恢复本机版本，但不登记裁决（已有记忆） */
  PROTECT: 'protect',
  /** 取回侧：本机也删除（已有"同步删除"记忆） */
  UNPROTECT: 'unprotect',
  /** 停手等裁决；推送侧保留远端版本，取回侧保护本机版本 */
  PROTECT_HOLD: 'protect-hold',
};

/** 删除类状态 → 冲突原因（文案见 unit.js 的 holdReasonText） */
const DELETE_STATE_REASON = {
  A9: 'delete-local',
  A11: 'remote-deleted',
  A12: 'delete-modify',
  A13: 'modify-delete',
};

/**
 * 推送方向（本机 → main）：这个单元要怎么进交付树？
 *
 * @param {{state:string, kind:string, path:string}} unit
 * @param {{decision?:{choice:string}|null, forced?:string|null}} ctx
 *   `decision` = 已记住的裁决；`forced` = 本轮裁决里显式选择的 'ours' | 'delete'
 * @returns {{action:string, reason?:string}}
 */
export function deliveryAction(unit, ctx = {}) {
  const { decision = null, forced = null } = ctx;

  // 显式裁决优先，跳过一切合并判断
  if (forced === 'delete') return { action: ACTION.DELETE };
  if (forced) return { action: ACTION.OURS };

  switch (unit.state) {
    case 'A2': // 仅本端改
    case 'A6': // 本端新增
      return { action: ACTION.OURS };

    case 'A4': // 两边都改（是否能拼上由内容层判断）
    case 'A8': // 双方各自新增同一路径（含无共同历史）
    case 'A5': // 旧实现保留分支
      return unit.kind === 'cache'
        ? { action: ACTION.CACHE_OURS }
        : { action: ACTION.MERGE };

    case 'A9': // 本端删除、远端未改 —— 删除绝不自动传播
    case 'A12': { // 本端删除 + 远端修改
      // 「已记住的裁决意味着什么」的唯一实现见 domain/decisions.js 的 decisionState：
      // 任何非空记录都算"用户已回答"，不在这里重写一遍那条规则。
      const remembered = decisionState(decision);
      if (remembered === 'delete') return { action: ACTION.DELETE };
      if (remembered === 'keep') return { action: ACTION.KEEP_REMOTE };
      return { action: ACTION.PROTECT_HOLD, reason: DELETE_STATE_REASON[unit.state] };
    }

    case 'A13': { // 远端删除 + 本端修改
      const remembered = decisionState(decision);
      if (remembered === 'delete' || decision?.choice === 'remote') {
        return { action: ACTION.KEEP_REMOTE }; // 接受删除
      }
      if (remembered === 'keep') return { action: ACTION.OURS };
      return { action: ACTION.PROTECT_HOLD, reason: DELETE_STATE_REASON.A13 };
    }

    // A1 已同步 / A3 仅远端改 / A7 远端新增 / A10 双方删除 / A11 远端删除
    // → 交付树天然保持 main 的样子，什么都不做
    default:
      return { action: ACTION.KEEP_REMOTE };
  }
}

/**
 * 取回方向（main → 本机）：这个单元在合并前后要怎么处理？
 *
 * 注意取回**不做** A5 的内容预合并：git 自己会做三路合并，预判只会与它打架。
 * 旧实现此处同样是"直接保护 + 登记"。
 */
export function retrievalAction(unit, ctx = {}) {
  const { decision = null } = ctx;

  if (unit.state === 'IGNORED') return { action: ACTION.PROTECT };

  switch (unit.state) {
    case 'A11': // 远端删除、本端未改
    case 'A12': // 本端删除 + 远端修改
    case 'A13': { // 远端删除 + 本端修改
      const remembered = decisionState(decision);
      if (remembered === 'delete') return { action: ACTION.UNPROTECT }; // 本机也删除
      if (remembered === 'keep') return { action: ACTION.PROTECT };     // 本机保留
      return { action: ACTION.PROTECT_HOLD, reason: DELETE_STATE_REASON[unit.state] };
    }

    case 'A4':
    case 'A8':
    case 'A5':
      if (unit.kind === 'cache') return { action: ACTION.CACHE_OURS };
      return { action: ACTION.MERGE };

    // A1 已同步 / A2 仅本机改 / A3 仅远端改 / A6 本机新增 / A7 远端新增
    // / A9 本机删除 / A10 双方删除 → 交给 git
    default:
      return { action: ACTION.PASSTHROUGH };
  }
}

export { DELETE_REASONS };
