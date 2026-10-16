/**
 * 忽略规则（纯函数）。
 *
 * 只保留两件事：
 *   1. `mergeIgnoreRules` —— 把配置里的规则与工作区忽略文件里的规则合成一份有序列表；
 *   2. `isMutedPath`     —— push / pull 共用的「这个路径本次不参与」判定。
 *
 * ## 为什么这里**没有** gitignore 匹配器
 *
 * 曾经有过一整套 `matchIgnoreRule(s)` / `globToRegExp`。它是死代码：
 * 真正决定"哪些文件进不了影子仓库"的是 git 自己读 `<gitdir>/info/exclude`
 * （见 `src/app/workspaces/mirror.js`），规则文本由 `mergeIgnoreRules` 拼好、
 * 原样写进那个文件，匹配交给 git。在 domain 里再实现一遍匹配不但没人调用，
 * 还会与 git 的真实语义悄悄分叉 —— 那种"两套规则各说各话"正是最难查的 bug。
 *
 * 所以：**本模块只负责规则的形状，不负责匹配。**
 */
import { normRel } from '../shared/paths.js';
import {
  isSessionLogRel,
  isRegenerableCache,
  sessionCacheIdOf,
  sessionIdOfPath,
} from '../shared/dsh-layout.js';

/**
 * 逐行清洗一段忽略规则文本。
 * 去空白、丢掉空行与 `#` 注释行，其余**原样**保留（`!` 例外与结尾斜杠都不能动）。
 *
 * @param {string} text
 * @returns {string[]}
 */
function cleanRules(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/** 把"规则数组 / 多行文本 / null"统一成一段文本，供 cleanRules 处理。 */
function asRuleText(value) {
  if (Array.isArray(value)) return value.join('\n');
  return String(value ?? '');
}

/**
 * 合成一个工作区最终生效的规则列表：**配置里的规则在前，忽略文件里的在后**。
 * 后者排在后面，因此可以用 `!` 覆盖配置（旧实现的行为：文件规则最后写进 `info/exclude`）。
 *
 * @param {{configRules?:string[]|string, fileRules?:string[]|string}} input
 * @returns {string[]}
 */
export function mergeIgnoreRules({ configRules = [], fileRules = [] } = {}) {
  return [
    ...cleanRules(asRuleText(configRules)),
    ...cleanRules(asRuleText(fileRules)),
  ];
}

/** 判断一个路径是否被「本机忽略」的会话集合命中（Set 与数组都接受）。 */
function sessionIsIgnored(ignoredSessions, id) {
  if (!ignoredSessions || id === null || id === undefined) return false;
  if (typeof ignoredSessions.has === 'function') return ignoredSessions.has(String(id));
  if (Array.isArray(ignoredSessions)) return ignoredSessions.includes(String(id));
  return false;
}

/**
 * 本机是否决定「这个路径不参与本次操作」——push / pull 共用的静音判定。
 *
 * 两类原因：
 *   1. 该路径上有**尚未裁决**的冲突（两边都改过，不能自动选边）；
 *   2. 它所属的会话被本机忽略 —— 会话日志看自己的 id，会话投影缓存跟随它服务的那份会话。
 *
 * 谓词与集合都由调用方注入（domain 不读盘）：
 * @param {string} rel
 * @param {object} deps
 * @param {Set<string>|string[]} [deps.ignoredSessions] 被忽略的会话 id
 * @param {Set<string>} [deps.pendingPaths] 已有未裁决冲突的路径
 * @param {(rel:string)=>boolean} [deps.isSessionLog]
 * @param {(rel:string)=>string|null} [deps.sessionIdOfPath]
 * @param {(rel:string)=>boolean} [deps.isRegenerableCache]
 */
export function isMutedPath(rel, deps = {}) {
  const {
    ignoredSessions = null,
    pendingPaths = null,
    isSessionLog = isSessionLogRel,
    sessionIdOfPath: idOfPath = sessionIdOfPath,
    isRegenerableCache: isCache = isRegenerableCache,
  } = deps;

  const p = normRel(rel);
  if (!p) return false;

  if (pendingPaths && typeof pendingPaths.has === 'function' && pendingPaths.has(p)) return true;

  let id = null;
  if (isSessionLog(p)) id = idOfPath(p);
  else if (isCache(p)) id = sessionCacheIdOf(p);

  return sessionIsIgnored(ignoredSessions, id);
}
