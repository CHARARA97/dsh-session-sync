/**
 * ZstdPort 的 Node 实现（`node:zlib` 的 zstd API）。
 *
 * 由旧 `lib/util.js` 的 zstd 部分整体迁移而来。为什么必须按帧切分再解：
 * 会话日志是**多帧 zstd、一次追加一帧**；Node 对截断帧可能返回部分输出，
 * 直接 `decompressSync` 会把「少了事件」当成「解出来了」。所以先按帧结构
 * 定位每个 frame 的边界，任一帧坏就整体返回 null —— **绝不静默丢事件**。
 *
 * 关于 `ZSTD_MAGIC` 的类型差异（有意为之）：
 * 端口文件 `src/ports/zstd-port.js` 是纯契约层，不能依赖 Buffer，所以它导出
 * `Uint8Array.from([...])`。而本文件要用 `buf.subarray(0,4).equals(MAGIC)` 比较，
 * `Uint8Array` 没有 `equals` 方法 —— 因此在这里显式转成 Buffer（`Buffer.from` 会复制）。
 */
import fs from 'node:fs';
import * as zlib from 'node:zlib';
import { ZSTD_MAGIC } from '../../ports/zstd-port.js';

// 旧 Node（没有 zstd）下这两个是 undefined：模块本身仍要能加载成功，
// 只是 hasZstd() 为 false、decode/encode 返回 null。
const zstdCompressSync = typeof zlib.zstdCompressSync === 'function' ? zlib.zstdCompressSync : null;
const zstdDecompressSync = typeof zlib.zstdDecompressSync === 'function' ? zlib.zstdDecompressSync : null;

/** 端口里的 Uint8Array → Buffer（见文件头说明）。 */
const MAGIC = Buffer.from(ZSTD_MAGIC);

export function hasZstd() {
  return typeof zstdCompressSync === 'function' && typeof zstdDecompressSync === 'function';
}

export function isZstd(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 4 && buf.subarray(0, 4).equals(MAGIC);
}

/**
 * 计算从 offset 开始的第一个完整 zstd 帧的结束位置。
 * 帧结构见 zstandard 格式规范；Node 对截断帧可能返回部分输出，所以先校验分帧。
 * 任何结构异常都抛错，由调用方（decode）统一转成 null。
 */
export function zstdFrameEnd(buf, offset = 0) {
  if (offset + 5 > buf.length || !buf.subarray(offset, offset + 4).equals(MAGIC)) throw new Error('bad-frame');
  const descriptor = buf[offset + 4];
  if (descriptor & 0x08) throw new Error('reserved-frame-bit');
  const single = Boolean(descriptor & 0x20);
  const contentSize = [single ? 1 : 0, 2, 4, 8][descriptor >>> 6];
  let cursor = offset + 5 + (single ? 0 : 1) + [0, 1, 2, 4][descriptor & 3] + contentSize;
  let last = false;
  while (!last) {
    if (cursor + 3 > buf.length) throw new Error('truncated-block-header');
    const block = buf.readUIntLE(cursor, 3);
    const type = (block >>> 1) & 3;
    if (type === 3) throw new Error('reserved-block-type');
    last = Boolean(block & 1);
    cursor += 3 + (type === 1 ? 1 : block >>> 3);
    if (cursor > buf.length) throw new Error('truncated-block');
  }
  cursor += descriptor & 0x04 ? 4 : 0;
  if (cursor > buf.length) throw new Error('truncated-checksum');
  return cursor;
}

/**
 * 解码完整 zstd 流（可能由多个帧组成）。
 * 任一帧损坏返回 null；skippable frame（magic 0x184D2A5?）直接跳过。
 */
export function decode(buf) {
  if (typeof zstdDecompressSync !== 'function') return null;
  if (!isZstd(buf)) return null;
  try {
    const chunks = [];
    let offset = 0;
    while (offset < buf.length) {
      // 跳过 skippable frame（magic 0x184D2A5?）
      if (offset + 8 <= buf.length && (buf.readUInt32LE(offset) & 0xfffffff0) === 0x184d2a50) {
        const end = offset + 8 + buf.readUInt32LE(offset + 4);
        if (end > buf.length) return null;
        offset = end;
        continue;
      }
      const end = zstdFrameEnd(buf, offset);
      chunks.push(zstdDecompressSync(buf.subarray(offset, end)));
      offset = end;
    }
    return Buffer.concat(chunks.map((c) => (Buffer.isBuffer(c) ? c : Buffer.from(c))));
  } catch {
    return null;
  }
}

/** 压缩成单个 zstd 帧；zstd 不可用时返回 null。 */
export function encode(buf) {
  if (typeof zstdCompressSync !== 'function') return null;
  try {
    const out = zstdCompressSync(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8'));
    return Buffer.isBuffer(out) ? out : Buffer.from(out);
  } catch {
    return null;
  }
}

/**
 * 只读文件开头，解出会话日志的第一帧（表头行），避免为了一行表头把整个日志读进内存。
 * 第一次读 64KiB，不够就按 4 倍增长，直到 maxBytes。
 */
export function readFirstFrame(file, maxBytes = 4 * 1024 * 1024) {
  if (typeof zstdDecompressSync !== 'function') return null;
  let fd = -1;
  try {
    fd = fs.openSync(file, 'r');
    let want = 64 * 1024;
    for (;;) {
      const size = Math.min(want, maxBytes);
      const raw = Buffer.alloc(size);
      const n = fs.readSync(fd, raw, 0, size, 0);
      const buf = raw.subarray(0, n);
      try {
        const end = zstdFrameEnd(buf, 0);
        return zstdDecompressSync(buf.subarray(0, end));
      } catch {
        if (n < size || size >= maxBytes) return null;
        want = size * 4;
      }
    }
  } catch {
    return null;
  } finally {
    if (fd >= 0) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
}

export function createZstdPort() {
  return { hasZstd, isZstd, decode, encode, readFirstFrame };
}
