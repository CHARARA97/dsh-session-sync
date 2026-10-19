# 发布流程

包名 `@charara97/dsh-session-sync`，发布到 <https://www.npmjs.com/package/@charara97/dsh-session-sync>。

## 一次性准备（每台机器只做一次）

1. **Node >= 22.15.0**。会话日志是 zstd 压缩，`node:zlib` 的 zstd API 自该版本起提供。
   版本不够时 `npm test` 会先被 `scripts/check-runtime.mjs` 拦下并说明原因。

   ```sh
   nvm use 22.23.2
   nvm alias default 22.23.2     # 让新终端也用它，否则下次发布又会撞 Node 20
   ```

2. **登录 npm**（账号需对 `@charara97` 这个 scope 有发布权）：

   ```sh
   npm login
   npm whoami        # 期望输出 charara97
   ```

   该账号开了 2FA，所以 `npm publish` 会要求一次性口令，见下文「2FA 的三种处理」。

## 每次发布：四步

```sh
cd /home/CHARARA97/Documents/deepseek-harness/default-workspace/dsh-session-sync

# 1) 确认干净：不应有未提交改动
git status --short

# 2) 抬版本号（选 patch / minor / major，见下节）
npm version patch --no-git-tag-version

# 3) 发布（自动跑 check-runtime → 重建 client.js → 全量测试 → 打包上传）
npm publish --cache .npm-cache

# 4) 验证
npm view @charara97/dsh-session-sync version --cache .npm-cache
npm view @charara97/dsh-session-sync dist.tarball --cache .npm-cache
```

> **本机必须带 `--cache .npm-cache`。** `~/.npm/_cacache` 所在的位置是只读的，
> 不带这个参数时任何 npm 命令都会以 `EROFS` 报错（读 registry、写日志都会失败）。
> 该目录已在 `.gitignore` 里，不会被提交或打包。

`prepublishOnly` 挂了 `npm test`：测试不通过就**不会上传**，不会留下半成品版本。
一整套大约 1–2 分钟（测试占大头）。

发布成功后打 tag 并推送：

```sh
git tag v1.2.0
git push --tags
```

## 版本号怎么定

| 变更性质 | 用哪个 | 本项目的例子 |
|---|---|---|
| 只改文案、注释、文档，行为不变 | patch | 文案校订 |
| 新增功能或修复缺陷，调用方无需改动 | minor | 会话选择隐藏子代理；修掉数据丢失 |
| 存储布局、配置文件格式、同步语义不兼容 | major | 改 `.chat-sync/ignore.json` 结构、改同步单位 |

注意本包的一个历史事实：**`1.1.1` 从未发布过**（git 里有过提交，registry 上没有）。
所以从 `1.1.0` 直接跳到 `1.2.0` 是正常的，不需要补 `1.1.1`。

`npm version` 会在本地 commit 并在 `package.json` 里改号；`--no-git-tag-version`
表示不改号后自动打 tag（tag 手动打，见上）。若你希望连 commit 一起自动做，去掉该参数即可。

## 2FA 的三种处理

账号开了双因素，`npm publish` 会返回 `EOTP`。三条路：

**A. 在终端里发布（最简单）**

```sh
npm publish
```

按提示在浏览器里确认，命令会等你确认完再上传。**注意**：`EOTP` 时 npm 打印的
浏览器链接是脱敏的，需要在**本机终端**里跑才能看到可点的提示。

**B. Automation token（非交互 / CI 用，天然绕过 OTP）**

npmjs.com → Access Tokens → Generate New Token → **Automation**，然后：

```sh
npm config set //registry.npmjs.org/:_authToken=<令牌>
npm publish
```

令牌会写进 `~/.npmrc`，替换原有凭据；注意别提交到仓库。

**C. 认证器里的一次性口令**

```sh
npm publish --otp=123456
```

## 失败对照

| 现象 | 原因 | 处理 |
|---|---|---|
| `EOTP` | 需要一次性口令 | 见上节 |
| `E401 Unauthorized` | 令牌过期 / 被撤销 | `npm login` 重新登录 |
| `EPUBLISHCONFLICT` / `cannot publish over` | 该版本号已存在 | 抬版本号后重发 |
| `运行时不满足要求：当前 Node v20… 没有 zstd` | Node 太旧 | `nvm use 22` |
| 测试失败 | 代码问题 | 修完再发；npm 不会上传 |
| `403 Forbidden` | 凭据无该 scope 的发布权 | 换有权限的账号 |

## 发布后

**发布 ≠ 上线。** 发布只是把包传到 registry；运行中的 DSH 仍加载 profile 里已装的版本。
要真正用上，还需要在 `<DSH_HOME>/profiles/<profile>` 里安装/切换并**重启 DSH**：

```sh
pnpm add @charara97/dsh-session-sync@1.3.2     # 在 profile 目录里
# 然后确认 package.json 的 dsh.profile.bundles 含该包名，重启 DSH
```

重启后核对：

```sh
curl -s http://127.0.0.1:3080/chat-sync/api/ping    # build 字段应变化
```

## 发错了怎么办

- **72 小时内**：`npm unpublish @charara97/dsh-session-sync@1.3.2`（同版本号不可再用）。
- **超过 72 小时或不想下架**：发一个新的 patch 修，并把旧的标记为废弃：

  ```sh
  npm deprecate @charara97/dsh-session-sync@1.3.2 "存在缺陷，请升级到 1.3.3"
  ```

## 发布前自查清单

- [ ] `git status --short` 为空
- [ ] `CHANGELOG.md` 已写本次变更
- [ ] `node -v` >= 22.15
- [ ] `npm whoami` 正常
- [ ] `npm publish --dry-run` 通过（可选，会跑一遍测试与打包但不上传）
- [ ] 包内容符合预期：`npm pack --dry-run --cache .npm-cache` 看一眼，不应含 `tests/`、`node_modules/`、`.npm-cache/`、`docs/HANDOFF.md`，且应含 `scripts/check-runtime.mjs`
