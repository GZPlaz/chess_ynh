import { post, del } from '../api.js';
import { html, el, icon, avatar, nameTag, toast, modal, CATEGORY_NAMES } from '../dom.js';
import { store, navigate } from '../app.js';
import { sound } from '../sound.js';

const GROUPS = [
  ['bullet', ['1+0', '2+1']],
  ['blitz', ['3+0', '3+2', '5+0', '5+3']],
  ['rapid', ['10+0', '10+5', '15+10', '30+0']],
];

export default async function play(root, { query }) {
  if (!store.me) {
    root.append(el(html`<div class="page page-narrow empty-state">
      <h1>Play people online</h1>
      <p>You need an account to play rated games, so your rating means something. It takes ten seconds.</p>
      <div class="row" style="justify-content:center;margin-top:16px">
        <a class="btn btn-primary" href="/signup">Create an account</a>
        <a class="btn" href="/login?next=/play">Log in</a>
      </div>
      <p class="faint" style="margin-top:28px">Or <a href="/computer">play a computer opponent</a> without signing up.</p>
    </div>`));
    return;
  }

  let rated = localStorage.getItem('rk.rated') !== '0';
  let seeking = null; // { tc, since }
  const page = el(html`<div class="page">
    <div class="page-title"><h1>Play online</h1><span class="muted">Pick a time control and we will find you an opponent.</span></div>
    <div class="cols">
      <div class="stack">
        <div class="card">
          <div class="card-head">
            <h2>Quick pairing</h2>
            <div class="seg" role="group" aria-label="Rated or casual">
              <button data-rated="1">Rated</button><button data-rated="0">Casual</button>
            </div>
          </div>
          <div class="seek-state"></div>
          ${GROUPS.map(([cat, tcs]) => html`<div class="tc-group">
            <div class="label">${icon(cat, 14)} ${CATEGORY_NAMES[cat]}
              <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">· your rating ${store.me.ratings[cat].rating}</span></div>
            <div class="quick q4">${tcs.map((tc) => html`<button data-tc="${tc}"><span class="tc">${tc.replace('+', ' + ')}</span><span class="cat">${tcHint(tc)}</span></button>`)}</div>
          </div>`)}
        </div>
        <div class="card row between row-wrap">
          <div><h3 style="margin:0 0 2px">Play a friend</h3><div class="muted small">Make a link and send it to them. Whoever opens it first gets the game.</div></div>
          <button class="btn" data-challenge>${icon('link')} Create challenge link</button>
        </div>
      </div>
      <div class="stack">
        <div class="card card-flush">
          <div class="card-head"><h3>Open seeks</h3><span class="faint small">People waiting for a game</span></div>
          <table class="table seeks" style="margin-top:8px"><tbody></tbody></table>
        </div>
        <p class="faint small">Rated games change your rating for that speed. Starting rating is 1200; your first 30 games move it faster while we figure out where you belong.</p>
      </div>
    </div>
  </div>`);
  root.append(page);

  const seekState = page.querySelector('.seek-state');
  const renderRated = () => page.querySelectorAll('[data-rated]').forEach((b) => b.classList.toggle('on', (b.dataset.rated === '1') === rated));
  renderRated();
  page.querySelectorAll('[data-rated]').forEach((b) => {
    b.onclick = () => { rated = b.dataset.rated === '1'; localStorage.setItem('rk.rated', rated ? '1' : '0'); renderRated(); };
  });

  function renderSeeking() {
    page.querySelectorAll('[data-tc]').forEach((b) => b.classList.toggle('on', seeking?.tc === b.dataset.tc));
    if (!seeking) { seekState.innerHTML = ''; return; }
    const secs = Math.floor((Date.now() - seeking.since) / 1000);
    seekState.innerHTML = String(html`<div class="seeking" style="margin-bottom:16px">
      <div class="spinner"></div>
      <div class="grow"><b>Looking for an opponent…</b><div class="small muted">${seeking.tc.replace('+', ' + ')} · ${rated ? 'rated' : 'casual'} · ${secs}s</div></div>
      <button class="btn btn-sm" data-cancel>Cancel</button></div>`);
    seekState.querySelector('[data-cancel]').onclick = cancel;
  }

  async function seek(tc) {
    if (seeking?.tc === tc) return cancel();
    if (!store.connected) { toast('Still connecting, try again in a moment.'); return; }
    try {
      const r = await post('/api/seeks', { tc, rated });
      if (r.gameId) { sound.notify(); navigate(`/game/${r.gameId}`); return; }
      seeking = { tc, since: Date.now() };
      renderSeeking();
    } catch (e) {
      if (e.data?.gameId) { toast(e.message); navigate(`/game/${e.data.gameId}`); return; }
      toast(e.message, 'error');
    }
  }

  async function cancel() {
    seeking = null;
    renderSeeking();
    try { await del('/api/seeks'); } catch { /* ignore */ }
  }

  page.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tc]');
    if (b) seek(b.dataset.tc);
    const acc = e.target.closest('[data-accept]');
    if (acc) acceptSeek(acc.dataset.accept);
    if (e.target.closest('[data-challenge]')) challengeDialog();
  });

  async function acceptSeek(id) {
    try {
      const r = await post(`/api/seeks/${id}/accept`);
      navigate(`/game/${r.gameId}`);
    } catch (e) {
      if (e.data?.gameId) { navigate(`/game/${e.data.gameId}`); return; }
      toast(e.message, 'error');
    }
  }

  function renderSeeks() {
    const tbody = page.querySelector('.seeks tbody');
    const list = store.seeks || [];
    if (!list.length) { tbody.innerHTML = '<tr><td class="faint">No one is waiting right now. Pick a time control and others will see you here.</td></tr>'; return; }
    tbody.innerHTML = String(html`${list.map((s) => html`<tr>
      <td><span class="who">${avatar(s.username, 26, null, s.look)} ${nameTag(s.username, s.look, { link: false })}</span></td>
      <td class="num">${s.rating}</td>
      <td class="num">${s.tc.replace('+', ' + ')}<div class="faint small">${s.rated ? 'rated' : 'casual'}</div></td>
      <td class="r">${s.username === store.me.username ? html`<span class="faint small">you</span>` : html`<button class="btn btn-sm btn-green" data-accept="${s.id}">Play</button>`}</td>
    </tr>`)}`);
  }
  renderSeeks();
  const off = store.on((what) => { if (what === 'seeks') renderSeeks(); if (what === 'paired') seeking = null; });
  const tick = setInterval(() => { if (seeking) renderSeeking(); }, 1000);

  // arrived from a quick-pairing button elsewhere
  const pre = query.get('tc');
  if (pre) {
    history.replaceState(null, '', '/play');
    const start = () => (store.connected ? seek(pre) : setTimeout(start, 150));
    start();
  }

  function challengeDialog() {
    const box = el(html`<div>
      <h2>Challenge a friend</h2>
      <label class="field"><span>Time control</span>
        <select class="input" name="tc">${GROUPS.flatMap(([cat, tcs]) => tcs.map((tc) => html`<option value="${tc}" ${tc === '10+0' ? 'selected' : ''}>${tc.replace('+', ' + ')} · ${CATEGORY_NAMES[cat]}</option>`))}</select>
      </label>
      <label class="field"><span>You play</span>
        <div class="seg" data-color><button data-c="white">White</button><button data-c="random" class="on">Random</button><button data-c="black">Black</button></div>
      </label>
      <label class="check"><input type="checkbox" name="rated"> Rated game</label>
      <div class="out" style="margin-top:12px"></div>
      <button class="btn btn-primary btn-block" data-make style="margin-top:8px">Create link</button>
    </div>`);
    let color = 'random';
    box.querySelectorAll('[data-c]').forEach((b) => {
      b.onclick = (e) => { e.preventDefault(); color = b.dataset.c; box.querySelectorAll('[data-c]').forEach((x) => x.classList.toggle('on', x === b)); };
    });
    const m = modal(box);
    box.querySelector('[data-make]').onclick = async (e) => {
      e.target.disabled = true;
      try {
        const { challenge } = await post('/api/challenges', {
          tc: box.querySelector('[name=tc]').value, color, rated: box.querySelector('[name=rated]').checked,
        });
        m.close();
        navigate(`/challenge/${challenge.code}`);
      } catch (err) { toast(err.message, 'error'); e.target.disabled = false; }
    };
  }

  return () => {
    off();
    clearInterval(tick);
    if (seeking) del('/api/seeks').catch(() => {});
  };
}

function tcHint(tc) {
  const [m, i] = tc.split('+');
  return i === '0' ? `${m} min` : `${m} min, +${i}s`;
}

