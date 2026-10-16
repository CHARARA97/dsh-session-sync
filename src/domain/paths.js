/**
 * 工作区在本机的路径解析（纯函数）。
 *
 * 换台电脑时用户名往往不同（`/home/alice/work` → `/home/bob/work`），
 * 而工作区登记表是**随仓库同步**的 —— 不重映射就会往一个本机并不存在的绝对路径里写东西。
 *
 * domain 不读盘、不读 `os.homedir()`：「这个路径在不在」与「本机主目录是什么」
 * 都由调用方注入，于是优先级可以被完整单测。
 *
 * `sessionSlugFromCwd` / `remapHomePrefix` 已迁到 `src/shared/`（domain 与 adapters 共用），
 * 这里原样再导出，让调用点只面对一个模块名。
 */
import { remapHomePrefix } from '../shared/paths.js';
import { sessionSlugFromCwd } from '../shared/dsh-layout.js';

export { remapHomePrefix, sessionSlugFromCwd };

/**
 * 不依赖 `node:path` 的 basename：`\` 与 `/` 都当分隔符。
 * 与 `path.basename` 对齐：忽略结尾分隔符，根路径返回空串。
 * 只在本模块内部用（workspaceBase 拼目录名），不是公开 API。
 */
function basename(p) {
  const s = String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
  const i = s.lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}

/** 拼接目录与名字，沿用 base 自己的分隔符风格（Windows 路径不会被混进 `/`）。 */
function joinPath(base, name) {
  const b = String(base);
  if (!name) return b.replace(/[\\/]+$/, '') || b;
  if (!b) return String(name);
  const sep = b.includes('\\') && !b.includes('/') ? '\\' : '/';
  return b.replace(/[\\/]+$/, '') + sep + name;
}

/**
 * 解析一个工作区在【本机】应该使用的真实目录。
 *
 * 优先级（逐条照抄旧实现 `engine.js` 的 `resolveWorkspacePath`，顺序即规格）：
 *   1. `override`          —— 界面上「改本机路径」写的（本机专属设置）
 *   2. `workspaceBase`     —— 配置里把各工作区统一放到某个目录下（拼 basename）
 *   3. `recorded` 且本机存在 —— 登记表里的路径（同一台机器）
 *   4. 主目录前缀重映射     —— `/home/alice/work` + home `/home/bob` → `/home/bob/work`
 *   5. 回退 `recorded`      —— 认不出来就原样返回，让上层报"路径不存在"
 *
 * @param {{id?:string, path?:string}} record 工作区登记项
 * @param {object} deps
 * @param {string|null} [deps.override] 本机覆盖路径
 * @param {string|null} [deps.workspaceBase] 统一目录
 * @param {string|null} [deps.home] 本机主目录（用于重映射）
 * @param {(abs:string)=>boolean} [deps.exists] 注入的存在性判断（domain 不读盘）
 * @returns {{path:string|null, source:'override'|'base'|'recorded'|'remapped'|'none', recorded?:string}}
 */
export function resolveWorkspacePath(record, deps = {}) {
  const {
    override = null,
    workspaceBase = null,
    home = null,
    exists = () => false,
  } = deps;

  const ws = record || {};

  if (typeof override === 'string' && override.trim()) {
    return { path: override.trim(), source: 'override' };
  }

  const base = String(workspaceBase ?? '').trim();
  if (base) {
    return { path: joinPath(base, basename(ws.path)), source: 'base' };
  }

  const recorded = String(ws.path ?? '');
  if (!recorded) return { path: null, source: 'none' };

  if (exists(recorded)) return { path: recorded, source: 'recorded' };

  // home 必须是注入的；没有 home 就不做重映射，直接回退原路径
  const remapped = home ? remapHomePrefix(recorded, home) : null;
  if (remapped && remapped !== recorded) {
    return { path: remapped, source: 'remapped', recorded };
  }

  return { path: recorded, source: 'recorded' };
}
