/**
 * 后端 HTTP 接口的唯一落点：API 前缀 + 两个极薄的 JSON 封装。
 *
 * 界面与宿主端的契约全部走这里（见 tests/client/render.test.mjs 的假 fetch 路由表）。
 * 约定：宿主端**错误也返回 HTTP 200**，body 是 { ok:false, error }，所以这里
 * 不做 HTTP 状态判断，只把 JSON 原样交给调用方。
 */
export const API = '/chat-sync/api/';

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
