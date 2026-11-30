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
  // 工作区登记表要按语义合并（sessionIds 取集合三方合并），不能当普通文本逐行拼。
  // 详见 domain/registry-merge.js 顶部说明：文本冲突一旦按「两边都留」处理，
  // 远端那份登记就丢了，会话在新机上会落到「未分组」且界面无法补救。
  if (p === 'storages/workspace.json') return 'registry';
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

/**
 * 停手原因（冲突情形）的清单与文案。
 *
 * **已经搬到 `cases.js`** —— 这里只做 re-export，保持旧调用点不变。
 * 为什么搬：同一套分类学以前在服务端（这里）与客户端各存一份，11 个原因里
 * 只有 4 个文案一致，1 个客户端根本没有。现在只有一份，客户端直接 import 同一文件。
 */
export { CONFLICT_REASONS as HOLD_REASONS, DELETE_REASONS } from './cases.js';

/**
 * 停手原因 → 给人看的一句话（**过程日志**用的长文案）。
 * 界面用的短文案是 `cases.js` 里的 `label`，两者同源、不会漂。
 */
export { caseLogText as holdReasonText } from './cases.js';
