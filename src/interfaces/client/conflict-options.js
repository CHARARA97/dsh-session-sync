/**
 * 客户端对"冲突情形"的唯一入口 —— **不再拥有自己的分类学**。
 *
 * 历史教训：这里曾经自己存了一份 `REASON_LABEL` / `DELETE_REASONS` / `DELETE_OPTIONS`，
 * 与宿主端的 `holdReasonText` 各写各的。结果 11 个原因里只有 4 个文案一致、
 * 1 个客户端根本没有（界面直接显示英文 `unreadable`）、还有 2 个原因两边都没有文案。
 *
 * 现在文案、选项、删除类判定、可修复判定全部来自 `src/domain/cases.js` ——
 * 客户端与宿主端**打包的是同一个文件**，物理上不可能再漂。
 */

import {
  caseLabel,
  caseCode,
  isDeleteReason,
  isRepairableReason,
  optionsFor as optionsForReason,
  DECISIONS,
} from '../../domain/cases.js';

/** 待裁决原因的界面文案（来自登记表；未知原因原样显示，绝不吞掉信息） */
export const reasonLabel = caseLabel;

/** 情形代号，显示在卡片副标题上：用户报障时念这一串就能直达登记表 */
export const reasonCode = caseCode;

/** 「一键全部设为」按钮上的统称（与卡片上的选项文案同源） */
export const BULK_LABEL = DECISIONS;

/** 某个冲突可选的裁决（`{ value, label, effect }`，与宿主端校验用的是同一份） */
export function optionsFor(conflict) {
  return optionsForReason(conflict.reason);
}

export { isDeleteReason, isRepairableReason };
