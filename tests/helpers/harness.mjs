/**
 * 极简测试骨架（新的单测/契约测试共用）。
 *
 * 旧测试各自抄了一份 `step`：这里收成一处，顺带把"失败也要继续跑完"
 * 和"退出码反映失败"固定下来。
 */
const results = [];

export function step(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      results.push(['ok', name]);
      process.stdout.write(`  ✓ ${name}\n`);
    })
    .catch((err) => {
      results.push(['fail', name, err]);
      process.stdout.write(`  ✗ ${name}\n    ${err?.message || err}\n`);
    });
}

/** 打印汇总并设置退出码。每个测试文件末尾调用一次。 */
export function finish() {
  const failed = results.filter((r) => r[0] === 'fail');
  process.stdout.write(`\n${results.length - failed.length}/${results.length} 通过\n`);
  if (failed.length) {
    process.exitCode = 1;
    for (const [, name, err] of failed) {
      process.stdout.write(`\n失败：${name}\n${err?.stack || err}\n`);
    }
  }
  return failed.length === 0;
}
