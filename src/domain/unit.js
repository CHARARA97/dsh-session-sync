/**
 * 单元（Unit）的形状与类型判定、路径谓词（纯函数）。
 *
 * 「单元」= 一次同步里被独立判定的最小对象：一份会话日志、一个工作区文件、
 * 一条派生缓存。这里只回答"它是什么"，不回答"该拿它怎么办"（那是 merge-policy.js）。
 *
 * `isSessionLogRel` / `isRegenerableCache` / `sessionCacheIdOf` / `sessionIdOfPath` / `shortId`
 * 已迁到 `src/shared/dsh-layout.js`（domain 与 adapters 都要用），这里原样再导出，
 * 让 domain 内部的调用点只面对一个模块名。
 */
import { normRel } from '../shared/paths.js';
import {
  isSessionLogRel,
  isRegenerableCache,
  sessionCacheIdOf,
  sessionIdOfPath,
  shortId,
} from '../shared/dsh-layout.js';

export { isRegenerableCache, sessionCacheIdOf, sessionIdOfPath, shortId };

/** 是不是会话日志（含 `sessions/` 目录前缀判断）。 */
export const isSessionLogPath = isSessionLogRel;

/**
 * 单元类型：
 *   - `session-log` 会话日志（有 `seq` 语义，只能严格追加）
 *   - `cache`       派生缓存（DSH 会重建，唯一允许自动裁决的例外）
 *   - `binary`      依赖目录 / 影子仓库（不逐行合并）
 *   - `text`        其余文本（可三路合并）
 *
 * 顺序即规格：会话日志优先于缓存，缓存优先于 binary/text。
 */
export function unitKindOf(rel) {
  if (isSessionLogPath(rel)) return 'session-log';
  if (isRegenerableCache(rel)) return 'cache';
  const p = normRel(rel);
  if (/(^|\/)(node_modules|workspace-repos)\//.test(p)) return 'binary';
  return 'text';
}

/**
 * 字节流判据。
 *
 * domain 不 import `node:buffer`（依赖规则要求纯），所以不用 `Buffer.isBuffer`，
 * 改用 Buffer 独有的 `equals` 方法识别；Uint8Array / 字符串 / null 都不算。
 */
function isByteBuffer(buf) {
  return Boolean(buf) && typeof buf === 'object'
    && typeof buf.length === 'number'
    && typeof buf.subarray === 'function'
    && typeof buf.equals === 'function';
}

/**
 * 像不像二进制：前 8192 字节里出现 `0x00` 就是二进制。
 * 非 Buffer 一律返回 false（调用方负责把"读不到"与"是文本"区分开）。
 */
export function looksBinary(buf) {
  if (!isByteBuffer(buf)) return false;
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i += 1) if (buf[i] === 0) return true;
  return false;
}

/** 所有「停手等裁决」的原因字符串。 */
export const HOLD_REASONS = Object.freeze([
  'divergent-session-history',
  'header-mismatch',
  'unreadable',
  'corrupt-session-log',
  'text-overlap',
  'binary-both-changed',
  'no-common-base',
  'remote-deleted',
  'delete-local',
  'delete-modify',
  'modify-delete',
]);

/**
 * 删除类冲突：界面据此把选项从「保留本机 / 采用远端 / 两边都留」
 * 换成「删除 / 保留」两个（删除的决定还会被记住）。
 */
export const DELETE_REASONS = Object.freeze([
  'remote-deleted',
  'delete-local',
  'delete-modify',
  'modify-delete',
]);

/**
 * 停手原因 → 给人看的一句话（界面与日志文案，属对外契约，逐字照抄）。
 * 未知原因原样返回 —— 不吞掉信息。
 */
export function holdReasonText(reason) {
  switch (reason) {
    case 'divergent-session-history': return '会话双方均有新增内容，序列号冲突，无法安全拼接';
    case 'header-mismatch': return '会话表头不一致';
    case 'unreadable': return '会话日志无法解析';
    case 'corrupt-session-log': return '会话日志已损坏（seq 不连续或重复），不会上传，以免把损坏同步到别的机器';
    case 'text-overlap': return '文件双方修改同一位置';
    case 'binary-both-changed': return '二进制文件双方均已修改';
    case 'no-common-base': return '无共同历史，无法判定改动来源';
    case 'remote-deleted': return '远端已删除、本机未修改；删除不会自动生效';
    case 'delete-local': return '本机已删除、远端未修改；删除不会自动传播';
    case 'delete-modify': return '本机已删除、远端已修改';
    case 'modify-delete': return '远端已删除、本机已修改';
    default: return reason;
  }
}
