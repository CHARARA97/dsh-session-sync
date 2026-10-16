/**
 * 纯格式化工具（不依赖 react，可直接单测）。
 */

/** 时间戳 → `YYYY-MM-DD HH:mm`；空值给空串 */
export function fmtTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 字节数 → 人类可读；0 给 `0 B` */
export function fmtSize(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return (i ? v.toFixed(1) : String(Math.round(v))) + ' ' + u[i];
}
