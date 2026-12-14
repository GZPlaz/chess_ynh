// Profile customisation: pick name colour, avatar, frame, flair and banner.
// More options unlock as you finish games; the owner has them all.

import { get, post } from '../api.js';
import { html, el, avatar, nameTag, tags, toast, icon, FLAIRS, RANK_TAGS } from '../dom.js';
import { store, refreshMe } from '../app.js';


export default async function customize(root) {
  if (!store.me) {
    root.append(el(html`<div class="page page-narrow empty-state"><h1>Customise your profile</h1>
      <p>Log in to choose colours, frames and banners. The more games you finish, the more you unlock.</p>
      <a class="btn btn-primary" href="/login">Log in</a></div>`));
    return;
  }
  let data;
  try { data = await get('/api/me/cosmetics'); } catch (e) { toast(e.message, 'error'); return; }
  let chosen = { ...data.chosen };
  const page = el('<div class="page customize"></div>');
  root.append(page);

  const lookOf = (c) => {
    const out = {};
    for (const s of data.slots) if (c[s.slot] !== s.items[0].id) out[s.slot] = c[s.slot];
    if (data.role !== 'user') out.role = data.role;
    if (data.ratingTag && !data.hideRatingTag) out.rank = data.ratingTag;
    if (data.wins) out.wins = data.wins;
    return out;
  };

  function swatch(slot, item) {
    const name = store.me.username;
    switch (slot) {
      case 'nameColor': return html`<span class="sw-name">${nameTag(name, { nameColor: item.id }, { link: false })}</span>`;
      case 'avatar': return avatar(name, 40, null, { avatar: item.id === 'auto' ? undefined : item.id });
      case 'frame': return avatar(name, 40, null, { frame: item.id === 'none' ? undefined : item.id, avatar: chosen.avatar === 'auto' ? undefined : chosen.avatar });
      case 'flair': return html`<span class="sw-flair flair flair-${item.id}">${FLAIRS[item.id] || '–'}</span>`;
      case 'banner': return html`<span class="sw-banner pbanner pbanner-${item.id}"></span>`;
      default: return '';
    }
  }

  function render() {
    const look = lookOf(chosen);
    const pct = data.next ? Math.min(100, (data.games / data.next) * 100) : 100;
    page.innerHTML = String(html`
      <div class="page-title"><h1>Customise your profile</h1><span class="muted">Shown next to your name all over the site.</span></div>
      <div class="cust-preview profile-head pbanner pbanner-${look.banner || 'plain'}">
        ${avatar(store.me.username, 76, null, look)}
        <div class="grow">
          <h1>${nameTag(store.me.username, look, { link: false })}</h1>
          <div class="muted small"><span class="level-chip">Level ${data.level}</span> · ${data.games} games finished</div>
        </div>
      </div>
      <div class="card cust-progress">
        ${data.role === 'owner' ? html`<div class="row"><span class="staff-tag staff-tag-lg tag-owner">Owner</span>
          <span class="grow muted">Everything is unlocked for you. The owner collection and prizes are hidden from everyone else; give them out from a player's page on the Moderation desk.</span></div>`
        : data.next ? html`<div class="row between small"><span>Next unlock at <b>${data.next}</b> games</span><span class="muted">${data.next - data.games} to go</span></div>
          <div class="progress"><span style="width:${pct}%"></span></div>
          <p class="small faint" style="margin:8px 0 0">Every finished game counts: rated or casual, against people or the computer.</p>`
        : html`<div class="small">You have unlocked everything there is to unlock. Impressive.</div>`}
      </div>
      <section class="card cust-slot">
        <h3>Tags</h3>
        <p class="small muted" style="margin-top:0">Tags are earned, not chosen: staff roles, a rating tag once you have a rating of 1600+ over at least 10 games
          (bullet, blitz or rapid), and a trophy for every tournament you win.</p>
        <div class="row row-wrap" style="gap:10px;align-items:center">
          <span>Yours:</span> ${tags(look) || html`<span class="faint small">none yet</span>`}
        </div>
        <div class="row row-wrap small faint" style="gap:8px;margin-top:10px">Rating tags: ${Object.entries(RANK_TAGS).map(([k, v]) => html`<span class="staff-tag rank-tag rank-${k}">${v}</span>`)}
          <span>at 1600 / 1800 / 2000 / 2200 / 2400</span></div>
        ${data.ratingTag ? html`<label class="check"><input type="checkbox" data-hide-rank ${data.hideRatingTag ? 'checked' : ''}> Hide my rating tag</label>` : ''}
      </section>
      ${data.slots.map((s) => {
        const level = s.items.filter((i) => i.kind === 'level');
        const special = s.items.filter((i) => i.kind === 'special');
        const owner = s.items.filter((i) => i.kind === 'owner');
        return html`<section class="card cust-slot">
          <h3>${s.label}</h3>
          <div class="cust-grid">${level.map((i) => option(s.slot, i))}</div>
          ${special.length ? html`<div class="cust-owner-head cust-prize-head">${icon('trophy', 14)} Prizes</div><div class="cust-grid">${special.map((i) => option(s.slot, i))}</div>` : ''}
          ${owner.length ? html`<div class="cust-owner-head">${icon('star', 14)} ${data.role === 'owner' ? 'Owner collection' : 'From the owner'}</div><div class="cust-grid">${owner.map((i) => option(s.slot, i))}</div>` : ''}
        </section>`;
      })}`);
    page.querySelector('[data-hide-rank]')?.addEventListener('change', async (e) => {
      try { data = await post('/api/me/cosmetics', { hideRatingTag: e.target.checked }); render(); refreshMe().catch(() => {}); } catch (err) { toast(err.message, 'error'); }
    });

    page.querySelectorAll('[data-slot]').forEach((b) => {
      b.onclick = async () => {
        if (b.classList.contains('locked')) return;
        const { slot, id } = b.dataset;
        const prev = chosen[slot];
        chosen[slot] = id;
        render();
        try {
          data = await post('/api/me/cosmetics', { [slot]: id });
          chosen = { ...data.chosen };
          refreshMe().catch(() => {});
        } catch (e) { chosen[slot] = prev; render(); toast(e.message, 'error'); }
      };
    });
  }

  function option(slot, i) {
    const on = chosen[slot] === i.id;
    const lockText = i.unlocked ? '' : `${i.games} games`;
    return html`<button class="cust-opt ${on ? 'on' : ''} ${i.unlocked ? '' : 'locked'} ${i.kind !== 'level' ? 'owner-item' : ''}"
      data-slot="${slot}" data-id="${i.id}" ${i.unlocked ? '' : 'aria-disabled="true"'} title="${i.unlocked ? i.name : `${i.name}: unlocks at ${lockText}`}">
      <span class="cust-sw">${swatch(slot, i)}</span>
      <span class="cust-name">${i.name}</span>
      ${lockText ? html`<span class="cust-lock">🔒 ${lockText}</span>` : on ? html`<span class="cust-lock cust-on">Wearing</span>` : i.granted && data.role !== 'owner' ? html`<span class="cust-lock">🎁 Gift</span>` : ''}
    </button>`;
  }

  render();
  document.title = 'Customise · Rookery';
  return () => { document.title = 'Rookery'; };
}
