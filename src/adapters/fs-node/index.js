/**
 * FsPort 的 Node 实现。
 *
 * 关键不变量：**会话日志只能通过 `writeAtomic` 写。**
 * 直接 `writeFileSync` 被打断会留下半截日志，而日志一旦被截断就再也解不开
 * （DSH 会拒绝加载整个会话，报 seq 断点）——没有「修一下继续用」这条路。
 * `write()` 只允许用于非会话日志（配置、manifest 之类可重写的小文件）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function createFsPort() {
  return {
    /** 读不到（不存在 / 无权限）返回 null，不抛。 */
    read(abs) {
      try { return fs.readFileSync(abs); } catch { return null; }
    },

    readText(abs) {
      try { return fs.readFileSync(abs, 'utf8'); } catch { return null; }
    },

    /** 直接覆盖写。**不要**用它写会话日志，见文件头。 */
    write(abs, data) {
      fs.writeFileSync(abs, data);
    },

    /**
     * 原子写：同目录临时文件 + rename。
     * rename 在同一文件系统内是原子的 —— 任何时刻被打断（断电、被杀、Ctrl-C），
     * 目标文件要么是旧内容、要么是新内容，绝不会是「写了一半」的日志。
     */
    writeAtomic(abs, data) {
      const dir = path.dirname(abs);
      const tmp = path.join(dir, `.${path.basename(abs)}.tmp-${randomUUID().slice(0, 8)}`);
      fs.writeFileSync(tmp, data);
      try {
        fs.renameSync(tmp, abs);
      } catch (e) {
        // rename 失败必须把临时文件清掉，否则失败一次就在目录里留一份垃圾
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        throw e;
      }
    },

    exists(abs) {
      return fs.existsSync(abs);
    },

    /** 失败返回 null（与 read 一致：调用方只需判真假）。 */
    stat(abs) {
      try {
        const s = fs.statSync(abs);
        return { size: s.size, mtimeMs: s.mtimeMs };
      } catch { return null; }
    },

    mkdirp(abs) {
      fs.mkdirSync(abs, { recursive: true });
    },

    /** 目录项名；目录不存在返回 []（扫描会话目录时不希望为了"没有"写 try/catch）。 */
    readdir(abs) {
      try { return fs.readdirSync(abs); } catch { return []; }
    },

    /** 不存在时静默 —— 「删掉一个本来就没有的东西」是已达成目标。 */
    unlink(abs) {
      try { fs.unlinkSync(abs); } catch { /* ignore */ }
    },

    rmdirRecursive(abs) {
      fs.rmSync(abs, { recursive: true, force: true });
    },

    /**
     * 生成同目录唯一路径：在 prefix 与 suffix 之间插入一个随机 UUID，
     * 不添加任何分隔符，所以结果的目录部分与 `prefix` 完全一致。
     * 例：uniquePath('/tmp/x/.log.tmp-', '') → '/tmp/x/.log.tmp-<uuid>'。
     */
    uniquePath(prefix, suffix) {
      return `${String(prefix ?? '')}${randomUUID()}${String(suffix ?? '')}`;
    },
  };
}
