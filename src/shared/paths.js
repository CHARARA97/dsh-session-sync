/**
 * 路径工具（纯函数）。
 *
 * `normRel` 是所有相对路径比较的前提：git 用 `/`，Windows 用 `\`，
 * 记忆里的路径带 `./` 前缀 —— 不归一化就会出现"同一个文件两个 key"。
 */

/** 归一化相对路径：统一分隔符、去掉前导 ./ 与 / */
export function normRel(p) {
  return String(p ?? '').replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/{2,}/g, '/');
}

/**
 * 把记录里别的机器的主目录换成本机主目录。
 * `/home/alice/work` → `/home/bob/work`；`C:\Users\alice\work` → 本机主目录\work。
 * 认不出来返回 null（调用方回退到原路径）。
 *
 * @param {string} recorded 记录中的绝对路径
 * @param {string} home 本机主目录（注入而非直接读 os.homedir()，保证可测）
 */
export function remapHomePrefix(recorded, home) {
  const posix = String(recorded).replace(/\\/g, '/');
  let m = /^(\/(?:home|Users)\/[^/]+)(\/.*)?$/.exec(posix);
  if (m) return home + (m[2] || '');
  if (/^\/root(\/.*)?$/.test(posix)) return home + (posix.slice(5) || '');
  m = /^[A-Za-z]:[\\/]Users[\\/][^\\/]+([\\/].*)?$/i.exec(String(recorded));
  if (m) return home + (m[1] || '').replace(/\\/g, '/');
  return null;
}
