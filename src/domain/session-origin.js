/**
 * 会话来源判定 —— 全工程**唯一**回答"这个会话是不是子代理启动的"。
 *
 * 为什么单独一个文件：判据一旦散落，就会变成"某处按 origin 判、某处按
 * delegationDepth 判、某处按 parentSession 判"，三者不等价，界面就前后矛盾。
 *
 * 判据（顺序不可颠倒）：
 *   1. `origin === 'subagent'`   —— 主判据。DSH 的类型契约里 `origin` 只有一个取值
 *      （`'subagent'`），官方侧边栏也是**只按它**隐藏子代理行；schema 校验会拒绝
 *      其它取值。子代理以 fork 方式创建时也照样带这个字段。
 *   2. `delegationDepth > 0`     —— 兜底。DSH 保证子代理是 `父深度 + 1`，
 *      万一某个版本只写深度不写 origin 也能判对。**不能单用**：只有深度、
 *      不看 origin 曾在别的插件里把子代理的完成误报成主任务完成。
 *   3. `parentSession` **不能**作判据 —— 它是 fork 血统：用户主动 fork 出来的
 *      会话同样带 `parentSession`，但 `origin` 缺失、深度为 0。拿它判子代理
 *      会把正常的分叉对话误标成子代理（本机实测 2/2 全中）。
 *
 * 读不到头部时判为普通会话：宁可把子代理当普通会话显示一次，也不要反过来
 * 把用户的会话从列表里藏起来。
 */

/** 子代理会话的 `origin` 取值（DSH 契约里只有一个） */
const SUBAGENT_ORIGIN = 'subagent';

/**
 * 一个会话属于哪一类来源。
 * @param {object|null} header 会话日志的第一行（`type: 'session'`），或含同名字段的对象
 * @returns {'user'|'subagent'}
 */
export function originOf(header) {
  if (!header || typeof header !== 'object') return 'user';
  if (header.origin === SUBAGENT_ORIGIN) return 'subagent';
  const depth = header.delegationDepth;
  return Number.isInteger(depth) && depth > 0 ? 'subagent' : 'user';
}

/** 便利断言：是不是子代理启动的会话 */
export function isSubagent(header) {
  return originOf(header) === 'subagent';
}
