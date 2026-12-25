/**
 * git `--progress` 输出 → 结构化传输进度（纯函数）。
 *
 * 为什么要有它：`logTransfer` 原来把所有 1%–99% 的进度行都丢掉，只留 100% 行，
 * 于是传输慢的几十分钟里过程日志一个字都不变 —— 用户只能盲等，分不清
 * 「在传」和「卡死」。这里把 git 的输出解析成可展示的结构，**不写日志**
 * （每 1% 一行会把日志淹掉），由 run 摘要把快照带给前端。
 *
 * git 的进度行形状（stderr，`\r` 刷新）：
 *   Receiving objects:  87% (126/144), 42.5 MiB | 50.0 KiB/s
 *   Resolving deltas:   35% (51/144)
 *   Unpacking objects:  60% (86/144)
 *   Writing objects:   100% (144/144), 42.5 MiB | 50.0 KiB/s, done.
 *   remote: Counting objects: 100% (144/144), done.
 */

/** 已知的进度阶段名（其余带百分比的段——如服务端自定义——仍按阶段名接收）。 */
const PHASES = new Set([
  'Enumerating objects',
  'Counting objects',
  'Compressing objects',
  'Receiving objects',
  'Resolving deltas',
  'Unpacking objects',
  'Writing objects',
]);

const UNIT = { B: 1, KiB: 1024, MiB: 1048576, GiB: 1073741824, KB: 1000, MB: 1000000, GB: 1000000000 };

/**
 * `42.5 MiB` / `50.0 KiB` → 字节数（只认解析得到的，认不出给 null）。
 * @param {string|null} text
 * @returns {number|null}
 */
export function parseSize(text) {
  if (!text) return null;
  const m = /^\s*([\d.]+)\s*([KMG]i?B|B)\s*$/i.exec(String(text));
  if (!m) return null;
  const n = Number(m[1]);
  const unit = UNIT[m[2]] ?? UNIT[m[2].toLowerCase()] ?? null;
  if (!Number.isFinite(n) || unit === null) return null;
  return Math.round(n * unit);
}

/**
 * 解析一行 git 进度。不是进度行（或无法识别）返回 null。
 *
 * @param {string} line
 * @returns {{phase:string, percent:number, done:number, total:number,
 *            bytes:number|null, bytesText:string|null, speed:string|null, remote:boolean}|null}
 */
export function parseTransferLine(line) {
  const text = String(line || '').trim();
  if (!text) return null;

  const remote = /^remote:\s*/i.test(text);
  const body = text.replace(/^remote:\s*/i, '');

  const m = /^([A-Za-z]+(?: [A-Za-z]+)*):\s*(\d+)%\s*\((\d+)\/(\d+)\)\s*(?:,\s*(.*))?$/.exec(body);
  if (!m) return null;
  const phase = m[1];
  if (!PHASES.has(phase)) return null;

  const percent = Number(m[2]);
  const done = Number(m[3]);
  const total = Number(m[4]);
  if (![percent, done, total].every(Number.isFinite)) return null;

  // 尾部：`42.5 MiB | 50.0 KiB/s` 或 `42.5 MiB | 50.0 KiB/s, done.` 或 `done.`
  const rest = (m[5] || '').replace(/,?\s*done\.?$/i, '').trim();
  const [sizeText = null, speedText = null] = rest ? rest.split('|').map((s) => s.trim()) : [];

  return {
    phase,
    percent,
    done,
    total,
    bytes: parseSize(sizeText),
    bytesText: sizeText,
    speed: speedText || null,
    remote,
  };
}

/**
 * 把「已过多少秒 + 百分比」换成一句人话的预计剩余。
 * 只在有百分比且 > 0 时给估计；否则返回 null（前端就不显示）。
 * @param {{percent?:number}|null} transfer
 * @param {number} elapsedMs
 * @returns {string|null}
 */
export function estimateRemaining(transfer, elapsedMs) {
  const pct = transfer?.percent;
  if (!Number.isFinite(pct) || pct <= 0 || pct >= 100) return null;
  const spent = Math.max(0, Number(elapsedMs) || 0);
  if (!spent) return null;
  const remaining = Math.round((spent * (100 - pct)) / pct / 1000);
  if (!Number.isFinite(remaining) || remaining <= 0) return null;
  if (remaining < 60) return `约 ${remaining} 秒`;
  return `约 ${Math.ceil(remaining / 60)} 分钟`;
}
