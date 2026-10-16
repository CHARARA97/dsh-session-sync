/**
 * 格式化与文本工具（纯函数，跨层可用）。
 * 由旧 lib/util.js 的格式化部分迁移而来。
 */

/** 文件/分支名安全的时间戳，如 2026-10-15T21-40-02 */
export function ts(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

export function firstLine(text) {
  return String(text ?? '').split('\n').find((l) => l.trim()) || '';
}

/** 截断长文本，用于日志/摘要 */
export function clip(text, max = 200) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
