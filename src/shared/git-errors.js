/**
 * 把 git 的 fetch/push 报错翻成一句能指导操作的话（纯函数）。
 *
 * 放在 shared 而不是 git-cli 适配器里：app 用例需要它来生成"该怎么做"的提示，
 * 而 app 不允许 import 适配器。
 */
import { clip } from './format.js';

export function authOrFetchError(r) {
  const err = String(r?.err || '');
  if (/could not read Username|terminal prompts disabled|Authentication failed|not logged in|failed to execute prompt/i.test(err)) {
    return 'GitHub 认证失败，请执行 gh auth login 并让 git 使用 gh 凭据助手。';
  }
  if (/Could not resolve host|unable to access|Connection (timed out|refused)|Failed to connect/i.test(err)) {
    return `无法连接远端：${clip(err)}；如 GitHub 访问不稳定，可在「连接设置」中配置 Git 代理。`;
  }
  return `读取远端失败：${clip(err || r?.code)}`;
}
