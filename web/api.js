// Requests to the simulator. A server started with COIL_TOKEN asks for it once.
let token = localStorage.coilToken || '';
export async function api(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: token ? { 'x-token': token } : {} });
  if (r.status === 401) { const t = prompt('Access token (COIL_TOKEN):'); if (t) { token = localStorage.coilToken = t; return api(url, opts); } }
  const text = await r.text(); let body; try { body = JSON.parse(text); } catch { body = { ok: false, error: text }; }
  return { ok: r.ok, body };
}
export const post = (url, body) => api(url, { method: 'POST', body: body === undefined ? '' : JSON.stringify(body) });
