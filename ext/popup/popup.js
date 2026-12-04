(() => {
  'use strict';
  const R = window.BatonRender;
  const B = window.BatonBridge;
  const { PLATFORMS, detectPlatform } = window.BatonPlatforms;

  const $ = id => document.getElementById(id);
  const state = { tab: null, platform: null, capture: null, settings: null, allowPartial: false, busy: false };

  function show(name) {
    for (const s of ['loading', 'unsupported', 'error', 'ready']) $('state-' + s).hidden = s !== name;
  }

  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  async function init() {
    state.settings = await B.getSettings();
    $('opt-user').checked = state.settings.includeUser;
    $('opt-meta').checked = state.settings.includeMeta;
    $('opt-num').checked = state.settings.numbered;
    $('sel-mode').value = state.settings.handoffMode;

    // popup.html?tab=<id> lets you open the popup as a normal tab for debugging / screenshots.
    const forced = +new URLSearchParams(location.search).get('tab');
    state.tab = forced ? await chrome.tabs.get(forced) : await B.activeTab();
    state.platform = state.tab && detectPlatform(state.tab.url || '');
    if (!state.platform && state.tab && !state.tab.url) {
      // URL hidden from us (rare): ask the page directly if Baton's content script is there.
      try {
        const r = await chrome.tabs.sendMessage(state.tab.id, { type: 'baton:capture' });
        if (r && r.ok) { state.platform = detectPlatform(r.capture.url); state.capture = state.platform ? r.capture : null; }
      } catch (e) { /* not a supported page */ }
    }
    if (!state.platform) {
      $('platform-chips').replaceChildren(...PLATFORMS.map(p => {
        const c = document.createElement('span'); c.className = 'chip'; c.textContent = p.name; return c;
      }));
      show('unsupported');
      return;
    }
    fillTargets();
    if (state.capture) render(); else await scan(false);
  }

  function fillTargets() {
    const sel = $('sel-target');
    sel.replaceChildren(...PLATFORMS.map(p => {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.id === state.platform.id ? p.name + ' (new chat / other account)' : p.name;
      return o;
    }));
    let t = state.settings.handoffTarget;
    if (!PLATFORMS.some(p => p.id === t) || t === state.platform.id) t = PLATFORMS.find(p => p.id !== state.platform.id).id;
    sel.value = t;
  }

  async function scan(loadEarlier) {
    if (!state.capture) show('loading');
    setBusy(true);
    try {
      const cap = await B.captureTab(state.tab.id, { loadEarlier });
      state.capture = cap;
      render();
      if (loadEarlier) B.toast('Loaded ' + plural(cap.messages.length, 'message'), 'ok');
    } catch (e) {
      $('error-text').textContent = friendlyError(e);
      show('error');
    } finally { setBusy(false); }
  }

  function friendlyError(e) {
    const m = String(e && e.message || e);
    if (/Cannot access|chrome:\/\//i.test(m)) return 'Chrome does not allow extensions on this page.';
    if (/Receiving end does not exist|Could not establish/i.test(m)) return 'Reload the chat tab once, then open Baton again.';
    return m;
  }

  function render() {
    const cap = state.capture;
    const P = state.platform;
    document.documentElement.style.setProperty('--accent', P.color);
    $('badge-name').textContent = P.name;
    $('chat-title').textContent = cap.title;
    $('chat-title').title = cap.title;
    $('count').textContent = plural(cap.messages.length, 'message') + ' found';
    $('warn-streaming').hidden = !cap.streaming || state.allowPartial;
    $('warn-incomplete').hidden = !cap.possiblyIncomplete;
    show('ready');

    const empty = cap.messages.length === 0;
    const blocked = empty || (cap.streaming && !state.allowPartial);
    document.querySelectorAll('[data-export]').forEach(b => { b.disabled = blocked || state.busy; });
    $('btn-select').disabled = empty || state.busy; // review tab handles a still-generating answer itself
    if (empty) {
      $('count').textContent = 'No messages found';
      $('warn-incomplete').hidden = false;
    }
    updateTokens();
  }

  function setBusy(b) {
    state.busy = b;
    document.querySelectorAll('[data-export], #btn-load-earlier, #btn-rescan').forEach(x => { x.disabled = b; });
    if (!b && state.capture) render();
  }

  function settingsForExport() {
    const s = state.settings;
    return { includeUser: s.includeUser, includeMeta: s.includeMeta, numbered: s.numbered };
  }

  function prepared(extra) {
    const s = state.settings;
    return R.prepare(state.capture, Object.assign({
      includeUser: s.includeUser,
      redactions: B.redactionRules(s),
      hideUrl: s.hideUrl
    }, extra || {}));
  }

  function guard() {
    if (!state.capture || !state.capture.messages.length) { B.toast('Nothing to export yet', 'err'); return false; }
    return true;
  }

  async function printCss() {
    try { return await (await fetch(chrome.runtime.getURL('print/print.css'))).text(); } catch (e) { return ''; }
  }

  /* ---------------- actions ---------------- */

  $('btn-md').addEventListener('click', () => {
    if (!guard()) return;
    const doc = prepared();
    B.download(R.toMarkdown(doc, settingsForExport()), R.baseName(doc) + '.md', 'text/markdown;charset=utf-8');
    B.toast('Markdown downloaded', 'ok');
  });

  $('btn-pdf').addEventListener('click', async () => {
    if (!guard()) return;
    const id = await B.stash({ capture: state.capture, settings: state.settings, selectedIds: null, autoPrint: true });
    await B.openPage('print/print.html', id);
    window.close();
  });

  $('btn-notion').addEventListener('click', async () => {
    if (!guard()) return;
    const { html, text } = R.toNotion(prepared(), settingsForExport());
    try {
      await B.copyRich(html, text);
      B.toast('Copied! Paste directly into Notion (Ctrl/⌘ + V)', 'ok');
    } catch (e) { B.toast('Clipboard blocked: ' + e.message, 'err'); }
  });

  $('btn-zip').addEventListener('click', async () => {
    if (!guard()) return;
    const doc = prepared();
    const files = R.bundleFiles(doc, Object.assign(settingsForExport(), { handoffMode: state.settings.handoffMode }), { css: await printCss() });
    const zip = window.BatonZip.makeZip(files, doc.exportedAt);
    B.download(new Blob([zip], { type: 'application/zip' }), R.baseName(doc) + '.zip');
    const code = files.filter(f => f.name.includes('/code/')).length;
    B.toast('ZIP downloaded' + (code ? ' · ' + plural(code, 'code file') : ''), 'ok');
  });

  $('btn-select').addEventListener('click', async () => {
    if (!state.capture) return;
    const id = await B.stash({ capture: state.capture, settings: state.settings, tabId: state.tab.id, selectedIds: null });
    await B.openPage('review/review.html', id);
    window.close();
  });

  $('btn-handoff').addEventListener('click', async () => {
    if (!guard()) return;
    const target = $('sel-target').value;
    const { text } = handoffText();
    try {
      await B.handoff(target, text);
      await B.saveSettings({ handoffTarget: target });
      window.close();
    } catch (e) { B.toast('Could not open: ' + e.message, 'err'); }
  });

  function handoffText() {
    return R.handoffPrompt(prepared({ includeUser: true }), { mode: $('sel-mode').value, lastTurns: state.settings.lastTurns });
  }

  function updateTokens() {
    if (!state.capture || !state.capture.messages.length) { $('tokens').textContent = ''; return; }
    const { tokens } = handoffText();
    $('tokens').textContent = '≈ ' + tokens.toLocaleString() + ' tokens' + (tokens > 30000 ? ' · large, try Compact' : '');
  }

  $('sel-mode').addEventListener('change', async () => {
    state.settings = await B.saveSettings({ handoffMode: $('sel-mode').value });
    updateTokens();
  });

  $('btn-partial').addEventListener('click', () => { state.allowPartial = true; render(); });
  $('btn-rescan').addEventListener('click', () => scan(false));
  $('btn-load-earlier').addEventListener('click', () => scan(true));
  $('btn-retry').addEventListener('click', () => { state.capture = null; scan(false); });

  for (const [id, key] of [['opt-user', 'includeUser'], ['opt-meta', 'includeMeta'], ['opt-num', 'numbered']]) {
    $(id).addEventListener('change', async e => {
      state.settings = await B.saveSettings({ [key]: e.target.checked });
      updateTokens();
    });
  }

  init().catch(e => { $('error-text').textContent = friendlyError(e); show('error'); });
})();
