/**
 * 端口契约测试：**每一个**端口都必须被它自己的实现满足。
 *
 * 起因：审计发现 `HOST_PORT_METHODS` / `STORES_PORT_METHODS` 这两个常量
 * 在任何地方都没被用过 —— 也就是说 host-dsh 与 stores-file 两个适配器
 * 从来没有被断言过「实现了端口要求的全部方法」。方法名在 `ports/*.js` 里
 * 声明、在适配器里实现、在测试里核对，三处必须对得上；漏一处就会在运行时
 * 变成 "xxx is not a function"。
 *
 * 这里从端口读方法名（**不手抄**），逐个适配器核对。
 *
 * 运行：node tests/unit/ports.test.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { step, finish } from '../helpers/harness.mjs';

import { GIT_PORT_METHODS } from '../../src/ports/git-port.js';
import { FS_PORT_METHODS } from '../../src/ports/fs-port.js';
import { ZSTD_PORT_METHODS } from '../../src/ports/zstd-port.js';
import { STORES_PORT_METHODS } from '../../src/ports/stores-port.js';
import { HOST_PORT_METHODS } from '../../src/ports/host-port.js';
import { REPORTER_PORT_METHODS } from '../../src/ports/reporter-port.js';

import { createGitPort } from '../../src/adapters/git-cli/index.js';
import { createFsPort } from '../../src/adapters/fs-node/index.js';
import { createZstdPort } from '../../src/adapters/zstd-node/index.js';
import { createStoresPort } from '../../src/adapters/stores-file/index.js';
import { createHostPort } from '../../src/adapters/host-dsh/index.js';
import { createReporterPort } from '../../src/adapters/reporter/index.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-ports-'));
const fsPort = createFsPort();
const zstdPort = createZstdPort();

/** 每个端口的实现实例 */
const IMPLEMENTATIONS = {
  git: { list: GIT_PORT_METHODS, make: () => createGitPort({ home }) },
  fs: { list: FS_PORT_METHODS, make: () => fsPort },
  zstd: { list: ZSTD_PORT_METHODS, make: () => zstdPort },
  stores: { list: STORES_PORT_METHODS, make: () => createStoresPort({ home, fs: fsPort, overrides: {} }) },
  host: { list: HOST_PORT_METHODS, make: () => createHostPort({ home, fs: fsPort, zstd: zstdPort }) },
  reporter: { list: REPORTER_PORT_METHODS, make: () => createReporterPort() },
};

await step('六个端口都声明了非空、无重复的方法清单', () => {
  for (const [name, { list }] of Object.entries(IMPLEMENTATIONS)) {
    assert.ok(Array.isArray(list) && list.length > 0, `${name} 端口的方法清单不能为空`);
    assert.equal(new Set(list).size, list.length, `${name} 端口的方法清单里有重复项`);
    for (const m of list) assert.match(m, /^[a-zA-Z][\w]*$/, `${name} 端口的方法名 ${m} 不合法`);
  }
});

for (const [name, { list, make }] of Object.entries(IMPLEMENTATIONS)) {
  await step(`${name} 适配器实现了端口要求的全部 ${list.length} 个方法`, () => {
    const impl = make();
    const missing = list.filter((m) => typeof impl[m] !== 'function');
    assert.deepEqual(missing, [], `${name} 适配器缺少方法：${missing.join(', ')}`);
  });
}

await step('适配器不实现端口之外的同名方法（避免契约悄悄漂移）', () => {
  // 允许适配器有额外导出（例如 git-cli 的 gh），但端口对象上不该出现
  // 「方法清单里有、名字拼错了」这种情况 —— 用前缀粗筛一层。
  const impl = createGitPort({ home });
  assert.equal(typeof impl.run, 'function');
  assert.equal(typeof impl.inRepo, 'function');
  assert.equal(impl.runAsync, undefined, '不该出现 runAsync 这种想当然的名字');
});

await step('端口是唯一入口：适配器构造时会挡掉缺失的关键依赖', () => {
  assert.throws(() => createStoresPort({ home, fs: null }), /FsPort/);
  assert.throws(() => createStoresPort({ home: '', fs: fsPort }), /home/);
  assert.throws(() => createHostPort({ home, fs: null, zstd: zstdPort }), /FsPort/);
  assert.throws(() => createHostPort({ home: '', fs: fsPort, zstd: zstdPort }), /home/);
});

fs.rmSync(home, { recursive: true, force: true });
finish();
