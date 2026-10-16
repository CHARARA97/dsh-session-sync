/**
 * ZstdPort —— 会话日志的压缩编解码与分帧。
 *
 * 实现：[src/adapters/zstd-node/index.js](../adapters/zstd-node/index.js)（`node:zlib` 的 zstd API）。
 *
 * 为什么单独成端口：会话日志是**多帧 zstd、一次追加一帧**。
 * Node 对截断帧可能返回部分输出，所以必须先按帧结构切分再解，任一帧损坏就整体判失败 ——
 * 绝不能静默丢事件。domain 层拿到的是这个端口，从而自己不必 import `node:zlib`。
 *
 * @typedef {object} ZstdPort
 * @property {() => boolean} hasZstd        当前运行时是否支持 zstd（旧 Node 为 false）
 * @property {(buf:Buffer) => boolean} isZstd
 * @property {(buf:Buffer) => Buffer|null} decode   多帧解到 EOF；任一帧坏 → null
 * @property {(buf:Buffer|string) => Buffer|null} encode
 * @property {(file:string, maxBytes?:number) => Buffer|null} readFirstFrame
 *   只读文件开头解出第一帧（表头行），避免为一行表头读整个日志。
 */

/** 端口必须实现的方法名；由 tests/unit/ports.test.mjs 断言。 */
export const ZSTD_PORT_METHODS = ['hasZstd', 'isZstd', 'decode', 'encode', 'readFirstFrame'];

/** zstd 帧魔数（小端 0xFD2FB528）。放在端口文件里，供实现与测试共用。 */
export const ZSTD_MAGIC = Uint8Array.from([0x28, 0xb5, 0x2f, 0xfd]);

export {};
