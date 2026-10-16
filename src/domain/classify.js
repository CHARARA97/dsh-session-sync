/**
 * 规格表 A：单元状态的分类（纯函数）。
 *
 * 只回答「三个版本存不存在、相不相等」，不看内容、不读盘、不调 git。
 * `b` / `l` / `r` 是 `{ sha, mode }` 或 null（分别代表共同祖先 B、本端 L、远端 R）。
 *
 * 判定顺序**本身就是规格** —— 逐条照抄旧实现 `lib/engine.js` 的 `classifyState`。
 * 顺序错了会改变行为，例如把 `same(l, b)` 提到删除分支之前，A11 就会被误判成 A3。
 */

/**
 * 规格表 A 的判定。
 * @param {{sha:string, mode?:string}|null} b 共同祖先版本
 * @param {{sha:string, mode?:string}|null} l 本端版本
 * @param {{sha:string, mode?:string}|null} r 远端版本
 * @returns {'A1'|'A2'|'A3'|'A4'|'A6'|'A7'|'A8'|'A9'|'A10'|'A11'|'A12'|'A13'}
 */
export function classifyState(b, l, r) {
  const same = (x, y) => Boolean(x && y && x.sha === y.sha) || (!x && !y);
  if (same(l, r)) return 'A1';                        // 已同步
  if (!b && l && !r) return 'A6';                     // 本端新增
  if (!b && !l && r) return 'A7';                     // 远端新增
  if (!b && l && r) return 'A8';                      // 双方独立新增同一 id
  if (b && !l && r) return same(r, b) ? 'A9' : 'A12'; // 本端删除（远端未改 / 远端也改了）
  if (b && l && !r) return same(l, b) ? 'A11' : 'A13';// 远端删除（本端未改 / 本端也改了）
  if (b && !l && !r) return 'A10';                    // 双方都删除
  if (same(l, b)) return 'A3';                        // 仅远端改
  if (same(r, b)) return 'A2';                        // 仅本端改
  return 'A4';                                        // 两边都改 —— 是否可拼接交给内容层
}

/**
 * A4 与 A5 的分界不在分类层。
 *
 * `classifyState` 看到的只有「两边都改了」（A4）；能不能自动合并要等内容层回答
 * （会话日志是否严格后缀、文本三路合并是否成功、是否二进制）。
 * 规格表 A 里 A5 =「两边都改·真冲突」，旧实现也从不把它当分类结果，
 * 只在上层判定失败时使用 —— 这个函数就是那个唯一的生产者，让 13 种状态都有出处。
 *
 * @param {boolean} mergeOk 内容层是否成功合并
 * @returns {'A4'|'A5'}
 */
export function refineA4(mergeOk) {
  return mergeOk ? 'A4' : 'A5';
}

/** 表 A 的状态 → 给人看的说法（界面文案，属对外契约，逐字照抄）。 */
export const STATE_LABEL = Object.freeze({
  A1: '已同步',
  A2: '仅本机已修改',
  A3: '仅远端已修改',
  A4: '双方已修改·可自动合并',
  A5: '双方已修改·待裁决',
  A6: '本机新增',
  A7: '远端新增',
  A8: '双方各自新增',
  A9: '本机已删除',
  A10: '双方均已删除',
  A11: '远端已删除',
  A12: '本机已删除·远端已修改',
  A13: '远端已删除·本机已修改',
  IGNORED: '已忽略',
});

/**
 * 需要人裁决的状态（旧 `unitStates()` 的 `needsDecision` 用的就是这个集合）。
 * 注意含 A5 —— 它是内容层判定失败后的状态名。
 */
export const NEEDS_DECISION_STATES = Object.freeze([
  'A5', 'A8', 'A9', 'A11', 'A12', 'A13',
]);

/**
 * 界面「条目状态」表的排序权重：越需要人关注越靠前。
 * 逐字照抄旧 `unitStates()` 里的 rank 表。
 */
export const STATE_RANK = Object.freeze({
  A5: 0, A8: 0, A9: 0, A11: 0, A12: 0, A13: 0,
  A4: 1,
  A2: 2, A6: 2,
  A3: 3, A7: 3,
  A1: 4,
  IGNORED: 5,
});
