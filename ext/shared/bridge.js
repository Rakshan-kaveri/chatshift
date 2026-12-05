/*
 * ChatShift — helpers shared by the popup, review tab and print preview.
 */
(function (root) {
  'use strict';

  const DEFAULTS = {
    includeUser: true,
    includeMeta: true,
    numbered: false,
    pageSize: 'A4',
    theme: 'dark',
    uiMode: 'simple',
    handoffMode: 'smart',
    handoffTarget: 'claude',
    lastTurns: 4,
    redactEmails: false,
    redactPhones: false,
    redactKeys: false,
    hideUrl: false,
    customRedactions: []
  };

  async function getSettings() {
    try {
      const r = await chrome.storage.local.get('settings');
      return Object.assign({}, DEFAULTS, r.settings || {});
    } catch (e) { return Object.assign({}, DEFAULTS); }
  }
  async function saveSettings(patch) {
    const s = Object.assign(await getSettings(), patch);
    await chrome.storage.local.set({ settings: s });
    return s;
  }

  async function activeTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
  }

  async function ensureContent(tabId) {
    try {
      const r = await chrome.tabs.sendMessage(tabId, { type: 'baton:ping' });
      if (r && r.ok) return true;
    } catch (e) { /* not injected yet (tab opened before install) */ }
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['shared/platforms.js', 'shared/extract.js', 'content/content.js']
    });
    return true;
  }

  async function captureTab(tabId, opts) {
    await ensureContent(tabId);
    const res = await chrome.tabs.sendMessage(tabId, { type: opts && opts.loadEarlier ? 'baton:loadEarlier' : 'baton:capture' });
    if (!res || !res.ok) throw new Error((res && res.error) || 'Capture failed');
    return res.capture;
  }

  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  async function stash(payload) {
    const id = newId();
    await chrome.storage.session.set({ ['capture:' + id]: payload });
    return id;
  }
  async function unstash(id) {
    const key = 'capture:' + id;
    const r = await chrome.storage.session.get(key);
    return r[key] || null;
  }
  async function restash(id, payload) { await chrome.storage.session.set({ ['capture:' + id]: payload }); }

  function openPage(page, id) {
    return chrome.tabs.create({ url: chrome.runtime.getURL(page) + '#' + encodeURIComponent(id) });
  }

  function download(data, filename, mime) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  async function copyRich(html, text) {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' })
      })]);
      return true;
    } catch (e) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  }

  function redactionRules(s) {
    const R = root.BatonRender;
    const rules = [];
    if (s.redactEmails) rules.push(R.PRESET_REDACTIONS.emails);
    if (s.redactPhones) rules.push(R.PRESET_REDACTIONS.phones);
    if (s.redactKeys) rules.push(R.PRESET_REDACTIONS.keys);
    (s.customRedactions || []).forEach(r => { if (r && r.find) rules.push({ find: r.find, replace: r.replace || '[redacted]' }); });
    return rules;
  }

  function toast(text, kind) {
    let el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.className = 'toast show ' + (kind || '');
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.className = 'toast'; }, 3200);
  }

  /** Dark by default; the sun/moon button flips it and the choice is remembered. */
  async function initTheme() {
    const btn = document.getElementById('theme-btn');
    const paint = t => {
      document.documentElement.dataset.theme = t;
      if (btn) btn.setAttribute('aria-label', t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
    };
    paint((await getSettings()).theme === 'light' ? 'light' : 'dark');
    if (btn) btn.addEventListener('click', async () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      paint(next);
      await saveSettings({ theme: next });
    });
  }

  async function handoff(platformId, text) {
    const P = root.BatonPlatforms.byId(platformId);
    if (!P) throw new Error('Unknown platform');
    try { await navigator.clipboard.writeText(text); } catch (e) { /* content script will still try to type it */ }
    return chrome.runtime.sendMessage({ type: 'baton:open-handoff', url: P.newChat, text });
  }

  root.BatonBridge = {
    DEFAULTS, getSettings, saveSettings, activeTab, captureTab, stash, unstash, restash, openPage,
    download, copyRich, redactionRules, toast, handoff, initTheme
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
