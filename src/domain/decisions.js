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

/** 取出某条原始记录（不规范化），内部使用。 */
function rawDecision(decisions, repo, path) {
  if (!decisions) return null;
  const key = decisionKey(repo, path);
  const d = typeof decisions.get === 'function' ? decisions.get(key) : decisions[key];
  return d && typeof d === 'object' ? d : null;
}

/**
 * 已记住的裁决，规范成两个值：
 *   - `'delete'` —— 存的就是 delete；
 *   - `'keep'`   —— **任何其他**非空 choice 都按"保持现状"理解；
 *   - `null`     —— 没有记忆。
 *
 * 把 `local` / `remote` / `both` 这类"不该出现在删除类里"的旧值也归一成 `'keep'`，
 * 是对旧实现行为的忠实还原：那边只判 `choice === 'delete'`，其余一律当"不再传播删除"。
 *
 * @param {object|Map<string,object>} decisions
 * @returns {'delete'|'keep'|null}
 */
export function rememberedChoice(decisions, repo, path) {
  const d = rawDecision(decisions, repo, path);
  if (!d || typeof d.choice !== 'string' || d.choice === '') return null;
  return d.choice === 'delete' ? 'delete' : 'keep';
}

/**
 * 还要不要再问一次这个删除？
 *
 * **旧实现的关键细节**：A9 / A12 分支里只要这个键上有*任何*已记住的决定，
 * 就视为"用户已经回答过"，直接保持现状 —— 而不是只认 `keep`。
 * 理由很实际：早期版本或别处可能写入 `local` / `remote` / `both`，
 * 只认 `keep` 的话这些脏值会让同一条冲突被**永远重复追问**。
 * `rememberedChoice` 会把它们归一成 `'keep'`，所以这里判"有没有记忆"即可。
 *
 * @returns {boolean} true = 需要问用户
 */
export function shouldAskDelete(decisions, repo, path) {
  return rawDecision(decisions, repo, path) === null;
}

/**
 * 写入一条裁决（不可变：返回新对象，不动入参）。
 *
 * `choice` 为空（null / '' / undefined）表示**删除这条记忆** ——
 * 与旧 `setUnitDecision(key, null)` 的语义一致，用于"取消忽略/重新纳入同步"。
 *
 * `at` 由调用方注入时间戳：domain 不读时钟，保证可测。
 *
 * @param {object} decisions 旧的 decisions 映射
 * @param {string} repo
 * @param {string} path
 * @param {'delete'|'keep'|null} choice
 * @param {number} [at]
 * @returns {object} 新的 decisions 映射
 */
export function applyDecision(decisions, repo, path, choice, at = null) {
  const base = decisions && typeof decisions === 'object' ? decisions : {};
  const key = decisionKey(repo, path);
  const next = { ...base };
  if (!choice) {
    delete next[key];
    return next;
  }
  next[key] = { choice: String(choice), at: typeof at === 'number' ? at : null };
  return next;
}

/** 架构文档里这一层的入口叫 `rememberChoice`；它就是 `applyDecision`。 */
export { applyDecision as rememberChoice };
