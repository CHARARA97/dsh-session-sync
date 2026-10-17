/**
 * 运行时前置检查：会话同步依赖 zstd，而 `node:zlib` 的 zstd API
 * 自 Node 22.15 / 23.8 起才提供。
 *
 * 为什么要有这一步：没有 zstd 时，`.jsonl.zstd` 会话日志无法解码，
 * 所有会话都会被当成"损坏"而停下等裁决 —— 症状离原因很远。
 * 与其让人从两条晦涩的测试失败里猜，不如在这里一句话说清。
 *
 * 由 `pretest` 与 `prepublishOnly` 调用。
 */
import zlib from 'node:zlib';

const has = typeof zlib.zstdCompressSync === 'function' && typeof zlib.zstdDecompressSync === 'function';

if (has) {
  process.exit(0);
}

const v = process.versions.node;
process.stderr.write(
  `\n运行时不满足要求：当前 Node v${v} 没有 zstd（node:zlib 的 zstdCompressSync / zstdDecompressSync）。\n`
  + '本插件的会话日志是 zstd 压缩的多帧文件，缺少 zstd 时无法解码、无法合并，\n'
  + '同步会把每个会话都当成损坏。\n\n'
  + '要求：Node >= 22.15.0（或 >= 23.8.0）。\n'
  + '如果你用 nvm：\n'
  + '  nvm install 22 && nvm use 22 && nvm alias default 22\n\n'
  + '验证：node -p "typeof require(\'node:zlib\').zstdCompressSync"\n\n',
);
process.exit(1);
