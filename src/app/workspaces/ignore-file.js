/**
 * 工作区忽略规则文件（`.dsh-chat-sync-ignore`）与本机规则合并。
 *
 * 为什么单独一层：这是**本机专属设置**，与"影子仓库怎么建"是两件事 ——
 * 它在用户的真实项目目录里放一个文件，并且该文件本身不参与同步。
 * 规则来源有两个（配置里的 `workspaceFiles` + 工作目录里的忽略文件），
 * 合并顺序决定了 `!` 例外能不能覆盖前面的规则，所以判定只有这一份。
 */
import path from 'node:path';
import { mergeIgnoreRules } from '../../domain/ignore.js';
import { WORKSPACE_IGNORE_NAMES, WORKSPACE_IGNORE_TEMPLATE } from '../../shared/defaults.js';

/**
 * @param {{fs:object, stores:object, log?:Function}} deps
 */
export function createWorkspaceIgnoreFile({ fs, stores, log = () => {} }) {
  /* ================= 工作区忽略规则文件 ================= */

  /** 工作区忽略规则文件的绝对路径（用户在项目根目录下自己编辑的那个文件） */
  function ignoreFilePath(realPath) {
    return path.join(realPath, WORKSPACE_IGNORE_NAMES[0]);
  }

  /** 读工作区忽略规则文件的内容（不存在返回 ''） */
  function readIgnoreFile(realPath) {
    if (!fs.exists(ignoreFilePath(realPath))) return '';
    return fs.readText(ignoreFilePath(realPath)) ?? '';
  }

  /** 写工作区忽略规则文件（用户的文件，原样写入） */
  function writeIgnoreFile(realPath, content) {
    const p = ignoreFilePath(realPath);
    fs.mkdirp(path.dirname(p));
    fs.write(p, String(content ?? ''));
    return p;
  }

  /** 没有就创建一个带说明的忽略文件（用户可以随时自己编辑；只读他自己的文件） */
  function ensureIgnoreFile(realPath, cfg) {
    if (cfg?.createWorkspaceIgnoreFile === false) return null;
    const p = ignoreFilePath(realPath);
    try {
      if (fs.exists(p)) return p;
      fs.mkdirp(path.dirname(p));
      fs.write(p, WORKSPACE_IGNORE_TEMPLATE);
      log('info', `已创建 ${p}（写入不想同步的文件，gitignore 语法；该文件不参与同步）`);
      return p;
    } catch { return null; }
  }

  /**
   * 工作区里被忽略的规则（gitignore 语法）。
   * 两个来源：配置里的 `workspaceFiles[wsId]`，以及工作目录下用户自己编辑的忽略文件。
   * **配置在前、文件在后** —— 后者可以用 `!` 覆盖前者。
   */
  function ignoreRules(wsId, realPath) {
    const ignore = stores.loadIgnore();
    const fromConfig = Array.isArray(ignore?.workspaceFiles?.[wsId]) ? ignore.workspaceFiles[wsId] : [];
    const fileTexts = [];
    for (const name of WORKSPACE_IGNORE_NAMES) {
      const text = fs.readText(path.join(realPath, name));
      if (typeof text === 'string' && text) fileTexts.push(text);
    }
    return mergeIgnoreRules({ configRules: fromConfig, fileRules: fileTexts.join('\n') });
  }

  return { ignoreFilePath, readIgnoreFile, writeIgnoreFile, ensureIgnoreFile, ignoreRules };
}
