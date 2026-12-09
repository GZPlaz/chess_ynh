// "Report this player" dialog, used on profiles and game pages.

import { post } from './api.js';
import { html, el, modal, toast } from './dom.js';
import { store, navigate } from './app.js';

const REASONS = [
  ['cheating', 'Cheating or engine use'],
  ['abuse', 'Abusive chat or behaviour'],
  ['sandbagging', 'Losing on purpose to farm or dump rating'],
  ['stalling', 'Stalling or walking away from games'],
  ['username', 'Offensive username'],
  ['other', 'Something else'],
];

export function openReport(username, gameId = null) {
  if (!store.me) { navigate('/login'); return; }
  const form = el(html`<form class="report-form">
    <h2>Report ${username}</h2>
    <p class="muted small">Reports go to the moderators and stay private. The player is not told who reported them.</p>
    <div class="reasons">${REASONS.map(([v, label], i) => html`
      <label class="check"><input type="radio" name="reason" value="${v}" ${i === 0 ? 'checked' : ''}> ${label}</label>`)}
    </div>
    <label class="field"><span>What happened? <span class="faint">(optional)</span></span>
      <textarea class="input" name="details" maxlength="1000" placeholder="${gameId ? 'Moves, chat lines, anything that helps.' : 'Game links, chat lines, anything that helps.'}"></textarea></label>
    ${gameId ? html`<p class="small faint">This game will be attached to the report.</p>` : ''}
    <div class="form-error" hidden></div>
    <div class="row" style="justify-content:flex-end">
      <button type="button" class="btn btn-ghost" data-cancel>Cancel</button>
      <button class="btn btn-primary">Send report</button>
    </div>
  </form>`);
  const m = modal(form);
  form.querySelector('[data-cancel]').onclick = () => m.close();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('.btn-primary');
    const err = form.querySelector('.form-error');
    btn.disabled = true;
    try {
      await post('/api/reports', {
        username,
        gameId,
        reason: form.reason.value,
        details: form.details.value,
      });
      m.close();
      toast('Thanks. The moderators will take a look.', 'good');
    } catch (ex) {
      err.hidden = false;
      err.textContent = ex.message;
      btn.disabled = false;
    }
  };
}
