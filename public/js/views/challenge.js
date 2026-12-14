import { get, post, del } from '../api.js';
import { html, el, avatar, copyText, toast, icon, CATEGORY_NAMES, POOL_NAMES } from '../dom.js';
import { store, navigate } from '../app.js';

export default async function challenge(root, { code }) {
  let data;
  try {
    data = await get(`/api/challenges/${code}`);
  } catch (e) {
    root.append(el(html`<div class="page page-narrow empty-state"><h1>Challenge not found</h1><p>${e.message}</p><a class="btn" href="/play">Find another game</a></div>`));
    return;
  }
  const c = data.challenge;
  if (c.gameId) { navigate(`/game/${c.gameId}`, { replace: true }); return; }
  const url = `${location.origin}/challenge/${c.code}`;
  const yourColor = c.color === 'random' ? 'random colour' : c.color === 'white' ? 'black' : 'white';

  const page = el(html`<div class="page page-narrow">
    <div class="card" style="text-align:center;padding:34px 24px">
      ${avatar(c.username, 64)}
      ${data.mine ? html`
        <h1 style="margin-top:14px">Waiting for your friend</h1>
        <p class="muted">Send them this link. The game starts as soon as they open it and accept.</p>
        <div class="row" style="max-width:520px;margin:18px auto">
          <input class="input" readonly value="${url}">
          <button class="btn btn-primary" data-copy>${icon('link')} Copy</button>
        </div>
        <div class="row" style="justify-content:center;gap:8px;margin-top:6px"><div class="spinner"></div><span class="faint">This page will move on by itself.</span></div>
        <p style="margin-top:22px"><button class="btn btn-ghost btn-sm" data-cancel>Cancel challenge</button></p>` : html`
        <h1 style="margin-top:14px">${c.username} challenges you</h1>
        <p class="muted">${c.tc.replace('+', ' + ')} ${CATEGORY_NAMES[c.category]} · ${c.rated ? `rated (${c.pool === 'any' ? 'all-time or seasonal, whichever is closer' : POOL_NAMES[c.pool].toLowerCase()})` : 'casual'} · you play ${yourColor}</p>
        ${store.me ? html`<button class="btn btn-green btn-big" data-accept style="margin-top:10px">Accept and play</button>`
          : html`<p style="margin-top:16px"><a class="btn btn-primary" href="/signup?next=/challenge/${c.code}">Sign up to play</a>
            <a class="btn" href="/login?next=/challenge/${c.code}">Log in</a></p>`}`}
    </div>
  </div>`);
  root.append(page);

  page.querySelector('[data-copy]')?.addEventListener('click', () => copyText(url));
  page.querySelector('[data-cancel]')?.addEventListener('click', async () => {
    await del(`/api/challenges/${c.code}`).catch(() => {});
    navigate('/play');
  });
  page.querySelector('[data-accept]')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const r = await post(`/api/challenges/${c.code}/accept`);
      navigate(`/game/${r.gameId}`);
    } catch (err) {
      if (err.data?.gameId) { navigate(`/game/${err.data.gameId}`); return; }
      toast(err.message, 'error');
      e.target.disabled = false;
    }
  });
}
