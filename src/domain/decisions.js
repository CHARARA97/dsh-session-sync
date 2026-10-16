/**
 * 「已记住的裁决」的语义（纯函数）。
 *
 * 为什么需要记忆：删除类冲突（A9 本机删除 / A11 远端删除 / A12 / A13）在旧实现里
 * 每推送一次就问一次，用户会被同一个删除反复拦住。约定是：**只有删除类**的决定
 * 值得记住（内容冲突不记 —— 下次状态变了要重新判定）。
 *
 * 本模块只做语义，不落盘：读写 `<HOME>/.chat-sync/ignore.json` 是 adapters 的事。
 * 数据结构与 stores-port 的 `IgnoreConfig.decisions` 一致：
 *
 *   decisions = { 'main:sessions/x/y/session.v4.jsonl.zstd': { choice: 'delete', at: 1791000000000 } }
 *
 * key 的拼法是兼容性要求：旧实现写的就是 `` `${repo}:${path}` ``，
 * 换了拼法会让已有用户的记忆全部失效（同一件事被重新问一遍）。
 */
import { DELETE_REASONS } from './unit.js';

/**
 * 裁决记忆的键。
 * @param {string} repo 'main' 或 'ws:<workspaceId>'
 * @param {string} path 相对 <DSH_HOME> 或工作区根的路径
 */
export function decisionKey(repo, path) {
  return `${repo}:${path}`;
}

/** 这个冲突原因是不是删除类（界面据此换成「删除 / 保留」两个选项）。 */
export function isDeleteReason(reason) {
  return DELETE_REASONS.includes(String(reason ?? ''));
}

/**
 * 一条已记住的裁决意味着什么 —— **这条规则只有这一份实现**。
 *
 *   - `'delete'` —— 存的就是 `delete`；
 *   - `'keep'`   —— **任何其他**非空记录都按"保持现状"理解；
 *   - `'ask'`    —— 没有记忆，还得问用户。
 *
 * 为什么 `'keep'` 的门槛是"有记录"而不是"choice === 'keep'"：
 * 早期版本或别处可能写入 `local` / `remote` / `both` 这些**在删除类里没有意义**的脏值。
 * 只认 `keep` 的话，这些脏值会让同一条删除冲突被**永远重复追问**；
 * 反过来，把它们一律当成"用户已经回答过、不要再传播删除"是安全的
 * —— 最坏结果是"删除没有同步过去"，而不是"数据被误删"。
 *
 * 注意 `{}`（有记录但没有 choice）同样算"已回答" → `'keep'`，这与
 * merge-policy 改造前的内联判定（`if (decision) …`）逐字等价。
 *
 * @param {{choice?:string}|null|undefined} decision 单条裁决记录
 * @returns {'delete'|'keep'|'ask'}
 */
export function decisionState(decision) {
  if (!decision) return 'ask';
  return decision.choice === 'delete' ? 'delete' : 'keep';
}
