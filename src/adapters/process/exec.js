/**
 * 子进程执行适配器（process/exec）。
 *
 * 由旧 `lib/util.js` 的 `run()` 整体迁移而来。这里导出两个名字，指向**同一个函数**：
 *   - `exec(cmd, args, opts)` —— 正式名字，端口实现与用例都用它；
 *   - `spawnResult`           —— 别名，保留旧代码里「这是一次 spawn 的结果」的读法。
 *
 * 契约（与旧实现逐条一致，app 层依赖这些细节，不是建议）：
 *  - **永远 resolve，不抛**；失败通过 `code`（-1 表示 spawn 失败）与 `err` 表达；
 *  - `missing: true` 表示可执行文件不存在（用于识别未安装 git/gh）；
 *  - `stdin` 无论有没有内容都会 `end()` —— 否则子进程会等一个永远不来的 EOF；
 *  - `onStderr` 每收到一段 stderr 就回调（`git --progress` 的实时进度靠它）；
 *  - 超时后 SIGKILL，并在 `err` 末尾追加 `(killed: timeout)`；
 *  - `binary: true` 时 `out` 是 Buffer，否则是 string。
 *
 * 旧实现留下的警示（不要重犯，本文件保留这条注释是有意的）：
 *   `1 << 31` 在 JS 里是**负数**（位运算按 32 位有符号计算）。旧代码一度把它当作
 *   `maxBuffer` 传给 `execFileSync`，直接抛错。本实现用 spawn + 手工累积输出，
 *   没有 `maxBuffer` 这个旋钮；若日后要加输出上限，写 `1 << 30` 或 `1073741824`，
 *   千万别写 `1 << 31`。
 */
import { spawn } from 'node:child_process';

export function exec(cmd, args, {
  cwd = undefined,
  env = undefined,
  timeoutMs = 120000,
  binary = false,
  onStderr = null,
  stdin = null,
} = {}) {
  return new Promise((resolve) => {
    const chunks = [];
    let err = '';
    let settled = false;
    let child;
    try {
      child = spawn(cmd, args, { cwd, env, windowsHide: true });
    } catch (e) {
      resolve({ code: -1, out: binary ? Buffer.alloc(0) : '', err: String(e?.message || e), missing: true });
      return;
    }
    const timer = setTimeout(() => {
      if (!settled) { try { child.kill('SIGKILL'); } catch { /* ignore */ } }
    }, Math.max(1000, timeoutMs));
    // 永远把 stdin 关掉：既喂给 hash-object，也避免子进程等一个永远不来的 EOF
    try {
      if (stdin !== null && stdin !== undefined) child.stdin.end(stdin);
      else child.stdin.end();
    } catch { /* 子进程可能已经退出 */ }
    child.stdout?.on('data', (d) => { chunks.push(d); });
    child.stderr?.on('data', (d) => { err += d.toString(); if (onStderr) { try { onStderr(d.toString()); } catch { /* ignore */ } } });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const msg = String(e?.message || e);
      resolve({ code: -1, out: binary ? Buffer.alloc(0) : chunks.map(String).join(''), err: msg, missing: e?.code === 'ENOENT' });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, out: binary ? Buffer.concat(chunks) : chunks.map(String).join(''), err: err + (code === null ? '\n(killed: timeout)' : '') });
    });
  });
}

/** `exec` 的别名 —— 同一个函数，只是名字更贴近「这是 spawn 的结果」。 */
export const spawnResult = exec;
