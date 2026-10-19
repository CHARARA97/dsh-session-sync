/**
 * 后端 HTTP 接口的唯一落点：API 前缀 + 两个极薄的 JSON 封装。
 *
 * 界面与宿主端的契约全部走这里（见 tests/client/render.test.mjs 的假 fetch 路由表）。
 * 约定：宿主端**错误也返回 HTTP 200**，body 是 { ok:false, error }，所以这里
 * 不做 HTTP 状态判断，只把 JSON 原样交给调用方。
 */
const API = '/chat-sync/api/';

export async function jget(p) {
  const r = await fetch(API + p, { headers: { Accept: 'application/json' } });
  return r.json();
}

export async function jpost(p, body) {
  const r = await fetch(API + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return r.json();
}

/**
 * 客户端异常上报：把前端崩掉的堆栈送到宿主日志。
 *
 * 为什么需要它：插件在浏览器里抛异常时，用户能看到的只是"面板空白"，
 * 宿主日志里一行都没有 —— 只能靠猜测时间线（"同步之后才出现"）定位。
 * 现在异常会带着区域名与组件栈写进日志，下次看 `~/.dsh/logs` 即可。
 *
 * 刻意用 `sendBeacon`/`keepalive` 语义之外的最简形式：失败就算了，
 * 不能因为上报本身再引发新的异常。
 */
export async function reportClientError(detail) {
  try {
    await fetch(API + 'client-error', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify(detail || {}),
    });
  } catch { /* 上报是尽力而为 */ }
}
