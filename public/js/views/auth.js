import { post } from '../api.js';
import { html, el, toast } from '../dom.js';
import { refreshMe, navigate, store } from '../app.js';

export default function auth(root, { mode, query }) {
  const next = safeNext(query.get('next'));
  if (store.me) { navigate(next, { replace: true }); return; }
  const signup = mode === 'signup';
  const page = el(html`<div class="page">
    <div class="auth card">
      <h1>${signup ? 'Create your account' : 'Welcome back'}</h1>
      <p class="muted" style="text-align:center">${signup ? 'Pick a name people will see across the board from you.' : 'Log in to play rated games.'}</p>
      <form novalidate>
        <label class="field"><span>Username</span>
          <input class="input" name="username" autocomplete="username" autocapitalize="off" spellcheck="false" required maxlength="20"></label>
        <label class="field"><span>Password</span>
          <input class="input" name="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" required maxlength="200"></label>
        ${signup ? html`<p class="faint small" style="margin-top:-6px">3 to 20 letters, numbers, - or _. Passwords need at least 8 characters.</p>` : ''}
        <div class="form-error" role="alert"></div>
        <button class="btn btn-primary btn-block btn-big" type="submit">${signup ? 'Sign up' : 'Log in'}</button>
      </form>
      <div class="alt">${signup
        ? html`Already have an account? <a href="/login${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}">Log in</a>`
        : html`New here? <a href="/signup${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}">Create an account</a>`}</div>
    </div>
  </div>`);
  root.append(page);
  const form = page.querySelector('form');
  const err = page.querySelector('.form-error');
  form.username.focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    err.textContent = '';
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      await post(signup ? '/api/auth/register' : '/api/auth/login', {
        username: form.username.value.trim(),
        password: form.password.value,
      });
      await refreshMe();
      toast(signup ? `Welcome to Rookery, ${store.me.username}.` : `Welcome back, ${store.me.username}.`, 'good');
      navigate(next);
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
    }
  };
}

function safeNext(n) {
  return n && /^\/[A-Za-z0-9/_?=&.-]*$/.test(n) && !n.startsWith('//') ? n : '/';
}
