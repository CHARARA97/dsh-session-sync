/**
 * 仓库准备与远端引导。
 *
 * 三件事：
 *  1. `ensureRepo` —— 把 DSH HOME 变成一个能推送的 git 仓库（init / remote / refspec /
 *     非交互身份 / 禁会话日志行级合并 / .gitignore / 把机器本地文件移出索引）。
 *  2. `bootstrapRemote` —— remote 为空时用 gh 查找或**创建私有**仓库；
 *     只复用"已确认私有"的仓库，确认不了就放弃（退化为本地快照），绝不上传。
 *  3. `fetchMain` —— 远端还是空仓库时 fetch 会失败，那不是错误，而是"第一次上传"的起点；
 *     用 ls-remote 把这两种情况分开。
 *
 * 为什么要单独一层：这些是"环境的一次性准备"，与"哪些单元要交付"完全无关。
 */
import path from 'node:path';
import { clip, ts } from '../shared/format.js';
import { authOrFetchError } from '../shared/git-errors.js';
import { BUILTIN_IGNORE, REQUIRED_IGNORE, MACHINE_LOCAL_TRACKED } from '../shared/defaults.js';
import { logTransfer } from './log-transfer.js';

/**
 * @param {{git:object, fs:object, stores:object, home:string, log?:Function}} deps
 */
export function createRepoSetup({ git, fs, stores, home, log = () => {} }) {
  let bootstrapAt = 0;
  let bootstrapError = null;

  const g = (args, opts) => git.run(args, opts);
  const ok = (r) => Boolean(r) && r.code === 0;

  /** 把 HOME 准备成一个可推送的主仓库 */
  async function ensureRepo(cfg) {
    if (!fs.exists(path.join(home, '.git'))) {
      const r = await g(['init', '-b', cfg.branch || 'main']);
      if (!ok(r)) return { ok: false, error: `git init 失败：${clip(r.err || r.code)}` };
    }

    if (cfg.remote) {
      const cur = await g(['remote', 'get-url', 'origin']);
      if (!ok(cur)) await g(['remote', 'add', 'origin', cfg.remote]);
      else if (String(cur.out).trim().replace(/\/+$/, '') !== String(cfg.remote).replace(/\/+$/, '')) {
        await g(['remote', 'set-url', 'origin', cfg.remote]);
      }
      // 只跟随主分支：默认 refspec 会把 ws/* 工作区分支也拉进主仓库
      await g(['config', 'remote.origin.fetch', `+refs/heads/${cfg.branch}:refs/remotes/origin/${cfg.branch}`]);
      if (await git.ghAvailable()) await g(['config', 'credential.helper', '!gh auth git-credential']);
    }

    await g(['config', 'user.name', cfg.gitUserName]);
    await g(['config', 'user.email', cfg.gitUserEmail]);
    await g(['config', 'core.autocrlf', 'false']);
    await g(['config', 'core.safecrlf', 'false']);
    await g(['config', 'commit.gpgsign', 'false']);

    // 会话日志绝不能交给 git 的行级合并：seq/turn/step 是格式自身的关系，混排会毁掉日志。
    // 写进 .git/info/attributes（本机文件，不随仓库同步）。
    try {
      const attrs = await g(['rev-parse', '--git-path', 'info/attributes']);
      if (ok(attrs)) {
        const p = path.resolve(home, String(attrs.out).trim());
        const rule = 'sessions/**/session*.jsonl* -merge';
        const cur = fs.exists(p) ? (fs.readText(p) || '') : '';
        if (!cur.split('\n').some((l) => l.trim() === rule)) {
          fs.mkdirp(path.dirname(p));
          fs.write(p, cur.replace(/\s*$/, '') + '\n' + rule + '\n');
        }
      }
    } catch (e) {
      // 不阻断同步，但**必须说出来**：没有这条属性，git 可能在合并时对会话日志做行级合并，
      // 而 seq/turn/step 是格式自身的关系，混排出来的日志 DSH 直接打不开。
      log('warn', `写 .git/info/attributes 失败（${String(e?.message || e)}）：`
        + '会话日志可能被 git 行级合并，建议手动加上 `sessions/**/session*.jsonl* -merge`。');
    }

    // .gitignore：不存在就生成；已存在（例如从旧插件迁移过来）只补上必须排除的条目，
    // **绝不整份重写** —— 用户手工加过的规则必须留着。
    const ignorePath = path.join(home, '.gitignore');
    if (!fs.exists(ignorePath)) {
      fs.write(ignorePath, BUILTIN_IGNORE.join('\n') + '\n' + (cfg.extraIgnore || []).join('\n') + '\n');
    } else {
      try {
        const cur = fs.readText(ignorePath) || '';
        const missing = REQUIRED_IGNORE.filter((t) => !cur.split('\n').some((l) => l.trim() === t));
        if (missing.length) {
          fs.write(
            ignorePath,
            cur.replace(/\s*$/, '\n') + '\n# 由 dsh-chat-sync 补上（同步引擎自身状态）\n' + missing.join('\n') + '\n',
          );
        }
      } catch (e) {
        // 这条比看起来严重：补不上的条目里包含 `.credentials.yaml` 与
        // `profiles/*/package.json`（含本机绝对路径）。不阻断同步，但必须让用户知道
        // 这些东西这次可能会被提交上去。
        log('warn', `补写 .gitignore 失败（${String(e?.message || e)}）：`
          + '机器本地文件（.credentials.yaml、profile 清单等）本次可能被提交，请手工确认 .gitignore。');
      }
    }

    // 把混进索引的机器本地文件移出跟踪（文件保留）
    try {
      const ls = await g(['ls-files', '--', ...MACHINE_LOCAL_TRACKED]);
      if (ok(ls) && String(ls.out).trim()) {
        await g(['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', ...MACHINE_LOCAL_TRACKED]);
      }
    } catch (e) {
      log('warn', `无法把机器本地文件移出 git 索引（${String(e?.message || e)}）：`
        + '它们这次可能仍会被提交（例如 .credentials.yaml、profile 清单）。');
    }

    return { ok: true };
  }

  /**
   * remote 为空时用 gh 查找/创建私有仓库。
   * 只复用**已确认私有**的仓库；确认不了就放弃，绝不上传。
   */
  async function bootstrapRemote(cfg) {
    if (cfg.autoRepo === false) {
      return { remote: null, error: '已关闭自动建仓（autoRepo=false），请先填写远端仓库地址。' };
    }
    if (bootstrapAt && Date.now() - bootstrapAt < 60000) {
      return { remote: null, error: bootstrapError || '刚刚已尝试自动建仓，请稍后重试。' };
    }
    bootstrapAt = Date.now();
    bootstrapError = null;

    if (!(await git.ghAvailable())) {
      bootstrapError = '本机没有可用的 gh（GitHub CLI）。请安装并执行 gh auth login，或在设置里手工填写私有仓库地址。';
      return { remote: null, error: bootstrapError };
    }

    const login = await git.gh(['api', 'user', '--jq', '.login']);
    const owner = cfg.repoOwner || (ok(login) ? String(login.out).trim() : '');
    if (!owner) {
      bootstrapError = '无法通过 gh 取到 GitHub 账号，请先 gh auth login。';
      return { remote: null, error: bootstrapError };
    }

    const repo = cfg.repoName || 'dsh-sync';
    const remote = `https://github.com/${owner}/${repo}.git`;

    const view = await git.gh(['repo', 'view', `${owner}/${repo}`, '--json', 'visibility']);
    if (ok(view)) {
      try {
        if (JSON.parse(view.out).visibility !== 'PRIVATE') {
          bootstrapError = `${owner}/${repo} 不是私有仓库，本次不会上传。请改用私有仓库。`;
          return { remote: null, error: bootstrapError };
        }
      } catch {
        bootstrapError = `无法确认 ${owner}/${repo} 的可见性，本次不会上传。`;
        return { remote: null, error: bootstrapError };
      }
      stores.writeConfig({ remote });
      return { remote, reused: true };
    }

    const args = ['repo', 'create', `${owner}/${repo}`, '--private'];
    if (cfg.repoDescription) args.push('--description', cfg.repoDescription);
    const created = await git.gh(args);
    if (!ok(created)) {
      bootstrapError = `自动创建私有仓库失败：${clip(created.err || created.code)}。可在 GitHub 手工建仓后填写地址。`;
      return { remote: null, error: bootstrapError };
    }
    stores.writeConfig({ remote });
    return { remote, created: true };
  }

  /** 上传前确认远端是私有仓库；gh 不可用或非 github 地址时只告警（用户是显式配置的地址） */
  async function guardPrivate(progress, remote) {
    const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(String(remote || '').trim());
    if (!m) {
      progress.warn('guard', '远端非 github.com 地址，跳过私有性校验（仅支持 GitHub 托管）。');
      return true;
    }
    if (!(await git.ghAvailable())) {
      progress.warn('guard', '本机无 gh，已跳过私有性校验；请自行确认仓库为私有。');
      return true;
    }
    const r = await git.gh(['repo', 'view', `${m[1]}/${m[2]}`, '--json', 'visibility']);
    if (!ok(r)) {
      progress.warn('guard', `无法确认 ${m[1]}/${m[2]} 的可见性，继续执行（gh: ${clip(r.err || r.code)}）。`);
      return true;
    }
    let vis = '';
    try { vis = JSON.parse(r.out).visibility; } catch { /* fallthrough */ }
    if (vis !== 'PRIVATE') {
      progress.error('guard', `${m[1]}/${m[2]} 不是私有仓库，已取消上传。`);
      return false;
    }
    progress.info('guard', `已确认远端 ${m[1]}/${m[2]} 为私有仓库。`);
    return true;
  }

  /**
   * fetch 主仓库。远端还是空仓库时 `fetch` 必然失败 —— 那是"第一次上传"的正常起点，
   * 用 ls-remote 区分，而不是把它当成错误报给用户。
   */
  async function fetchMain(progress, cfg) {
    const fetch = await g(['fetch', 'origin', '--prune', '--progress'], {
      timeoutMs: 600000,
      onStderr: (d) => logTransfer(progress, 'fetch', d),
    });
    if (ok(fetch)) return { ok: true };

    const probe = await g(['ls-remote', '--heads', 'origin', `refs/heads/${cfg.branch}`], { timeoutMs: 120000 });
    if (ok(probe) && !String(probe.out).trim()) {
      progress.info('fetch', `远端尚无 ${cfg.branch} 分支，执行首次上传。`);
      return { ok: true, remoteMissing: true };
    }
    return { ok: false, error: authOrFetchError(fetch) };
  }

  /** 打一个本地快照提交（只提交，不推送）。取回前必须先固定本机状态，git 才肯合并。 */
  async function snapshotLocalState(progress, cfg, opts = {}) {
    const { gitFor = g, kindLabel = '主数据' } = opts;
    const st = await gitFor(['status', '--porcelain']);
    if (!ok(st) || !String(st.out).trim()) return false;
    const count = String(st.out).split('\n').filter(Boolean).length;
    await gitFor(['add', '-A'], { timeoutMs: 900000 });
    const cm = await gitFor(['commit', '-m', `${cfg.commitMessage}: 取回前的本机快照 (${ts()})`]);
    if (!ok(cm)) {
      progress.warn('snapshot', `${kindLabel} 本机改动无法提交为快照：${clip(cm.err || cm.out)}`);
      return false;
    }
    progress.info('snapshot', `${kindLabel} 已将本机 ${count} 项改动提交为本地快照（仅本地提交，不上传）。`);
    return true;
  }

  return { ensureRepo, bootstrapRemote, guardPrivate, fetchMain, snapshotLocalState };
}
