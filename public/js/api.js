export class ApiError extends Error {
  constructor(status, message, data) { super(message); this.status = status; this.data = data; }
}

// The build this page was loaded with. When the server answers with another
// one, the site was upgraded under us: reload to get the matching code (once
// per build, so a mismatch can never loop).
const BUILD = document.querySelector('meta[name="rookery-build"]')?.content || null;
function checkBuild(res) {
  const server = res.headers.get('X-Rookery-Build');
  if (!BUILD || !server || server === BUILD) return;
  if (sessionStorage.getItem('rk.reloadedFor') === server) return;
  sessionStorage.setItem('rk.reloadedFor', server);
  location.reload();
}

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json', 'X-Rookery': '1' } : { 'X-Rookery': '1' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection.');
  }
  checkBuild(res);
  let data = null;
  try { data = await res.json(); } catch { /* not json */ }
  if (!res.ok) throw new ApiError(res.status, data?.error || `Request failed (${res.status})`, data);
  return data;
}

export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const del = (p) => api('DELETE', p);
export const patch = (p, b) => api('PATCH', p, b);

// EventSource with named handlers; returns a close function.
export function stream(path, handlers) {
  const es = new EventSource(path);
  for (const [name, fn] of Object.entries(handlers)) {
    if (name === 'open' || name === 'error') es.addEventListener(name, fn);
    else es.addEventListener(name, (e) => { try { fn(JSON.parse(e.data)); } catch (err) { console.error(err); } });
  }
  return () => es.close();
}
