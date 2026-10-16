/**
 * 忽略规则（纯函数）。
 *
 * 两个层次：
 *   1. **规则的形状**：`parseIgnoreRules` / `mergeIgnoreRules` —— 把配置里的规则
 *      与工作区忽略文件里的规则合成一份有序列表。
 *   2. **匹配**：`matchIgnoreRule`（单条）/ `matchIgnoreRules`（按顺序求值）。
 *
 * ## 支持的 gitignore 子集（有意保守，不假装支持全部）
 *
 * 支持：`#` 注释、`!` 取反、结尾 `/` 只匹配目录、含 `/`（或前导 `/`）锚定根、
 *       `*`（不跨 `/`）、`**`（跨 `/`；`**` 后接 `/` 时可匹配零层目录）、`?`（单个非 `/` 字符）。
 * 不支持（按字面量匹配，不会静默当成通配）：`[a-z]` 字符类、`\` 转义、
 *       以 `**` 结尾以外的复杂形态、gitignore 的「父目录被忽略则子路径全忽略」推导。
 *
 * 一处有意的取向：**没有尾斜杠的模式，同时匹配同名目录下的全部内容**
 * （`build` 命中 `build/`、`build/x`）。gitignore 的实际行为依赖"它是不是目录"，
 * 而 domain 不读盘、无从判断；两害相权，宁可多忽略一个目录，也不把构建产物同步出去。
 */
import { normRel } from '../shared/paths.js';
import {
  isSessionLogRel,
  isRegenerableCache,
  sessionCacheIdOf,
  sessionIdOfPath,
} from '../shared/dsh-layout.js';

/** 需要转义的 regex 元字符（逐个字符判断，不引入 node: 依赖）。 */
const REGEX_SPECIALS = '.*+?^${}()|[]\\';

/** 把 glob 片段翻成正则源码。 */
function globToRegExp(pattern) {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        // `**/` 可以匹配"零层目录"，所以 `**/foo` 也命中根下的 foo
        if (pattern[i + 2] === '/') { out += '(?:.*/)?'; i += 2; }
        else { out += '.*'; i += 1; }
      } else {
        out += '[^/]*';
      }
      continue;
    }
    if (ch === '?') { out += '[^/]'; continue; }
    out += REGEX_SPECIALS.includes(ch) ? '\\' + ch : ch;
  }
  return out;
}

/**
 * 一条规则是不是取反（`!` 前缀）。
 * `matchIgnoreRule` 自己会剥掉 `!`，取反的语义由 `matchIgnoreRules` 按顺序处理。
 */
export function isNegatedRule(rule) {
  return String(rule ?? '').trim().startsWith('!');
}

/**
 * 单条规则是否命中一个相对路径。
 *
 * `!` 前缀只被剥掉、不在这里产生取反效果 —— 也就是说本函数回答的是
 * "这条规则的**模式**命中了吗"，而不是"最终该不该忽略"。要最终结论用 `matchIgnoreRules`。
 *
 * @param {string} rel 相对 <DSH_HOME> 的路径（或工作区内的相对路径）
 * @param {string} rule 单条规则
 */
export function matchIgnoreRule(rel, rule) {
  const raw = String(rule ?? '').trim();
  if (!raw || raw.startsWith('#')) return false;
  const body = raw.startsWith('!') ? raw.slice(1) : raw;
  if (!body) return false;

  const dirOnly = /\/+$/.test(body);
  let pattern = dirOnly ? body.replace(/\/+$/, '') : body;
  // 前导 `/` 只表示"锚定根"，不参与匹配；含 `/` 的规则同样锚定根
  const anchored = pattern.startsWith('/') || pattern.includes('/');
  pattern = pattern.replace(/^\/+/, '');
  if (!pattern) return false;

  const p = normRel(rel);
  if (!p) return false;

  // 锚定：从根开始匹配；非锚定：允许出现在任意层级（`(?:.*/)?`）
  const head = anchored ? '^' : '^(?:.*/)?';
  const tail = '(?:/.*)?$'; // 命中目录时其后代一并命中（见文件头注释）
  const re = new RegExp(head + globToRegExp(pattern) + tail);
  return re.test(p);
}

/**
 * 一组规则是否最终忽略该路径：**按顺序求值，最后命中的规则生效**。
 * `!` 开头的规则表示取消忽略（必须排在要覆盖的规则之后）。
 *
 * @param {string} rel
 * @param {string[]|string} rules 规则数组，或一段多行文本 / 单条规则
 */
export function matchIgnoreRules(rel, rules) {
  const list = Array.isArray(rules)
    ? rules
    : (typeof rules === 'string' ? rules.split('\n') : []);
  let ignored = false;
  for (const rule of list) {
    if (!matchIgnoreRule(rel, rule)) continue;
    ignored = !isNegatedRule(rule);
  }
  return ignored;
}

/**
 * 兼容别名：架构文档里把这一层的入口写成 `matchIgnore`。
 * 它等价于 `matchIgnoreRules`（列表级），也接受单条规则字符串。
 */
export const matchIgnore = matchIgnoreRules;

/**
 * 逐行解析一段忽略文件文本。
 * 去空白、丢掉空行与 `#` 注释行，其余**原样**保留（`!` 例外与结尾斜杠都不能动）。
 *
 * 注意：旧实现是把带 `#` 的行也一并塞进 git 的 `info/exclude`（由 git 当注释），
 * 这里提前丢掉 —— 效果相同，但下游不必再依赖 git 的注释规则。
 *
 * @param {string} text
 * @returns {string[]}
 */
export function parseIgnoreRules(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/** 把"规则数组 / 多行文本 / null"统一成一段文本，供 parseIgnoreRules 处理。 */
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
    ...parseIgnoreRules(asRuleText(configRules)),
    ...parseIgnoreRules(asRuleText(fileRules)),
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
