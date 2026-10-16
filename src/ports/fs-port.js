/**
 * FsPort —— 文件系统访问。
 *
 * 实现：[src/adapters/fs-node/index.js](../adapters/fs-node/index.js)。
 * 所有"同步操作会改本机文件"的地方都必须经过这里，尤其是 `writeAtomic`：
 * 会话日志的原子写是「只增不减」不变量的一部分（写一半的日志再也解不开）。
 *
 * @typedef {{size:number, mtimeMs:number}} Stat
 *
 * @typedef {object} FsPort
 * @property {(abs:string) => Buffer|null} read                   读不到返回 null（不抛）
 * @property {(abs:string) => string|null} readText
 * @property {(abs:string, data:Buffer|string) => void} write     直接覆盖写（仅用于非会话日志）
 * @property {(abs:string, data:Buffer|string) => void} writeAtomic
 *   同目录临时文件 + rename。任何时刻中断，目标文件要么是旧内容、要么是新内容。
 *   **会话日志的唯一写入通道。**
 * @property {(abs:string) => boolean} exists
 * @property {(abs:string) => Stat|null} stat
 * @property {(abs:string) => void} mkdirp
 * @property {(abs:string) => string[]} readdir                   返回目录项名；不存在返回 []
 * @property {(abs:string) => void} unlink                        不存在时静默
 * @property {(abs:string) => void} rmdirRecursive
 * @property {(prefix:string, suffix:string) => string} uniquePath  生成同目录唯一路径（临时文件用）
 */

/** 端口必须实现的方法名；由 tests/unit/ports.test.mjs 断言。 */
export const FS_PORT_METHODS = [
  'read', 'readText', 'write', 'writeAtomic', 'exists', 'stat',
  'mkdirp', 'readdir', 'unlink', 'rmdirRecursive', 'uniquePath',
];

export {};
