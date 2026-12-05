(() => {
  'use strict';
  const R = window.BatonRender;
  const B = window.BatonBridge;
  const { PLATFORMS, detectPlatform, byId, shortName } = window.BatonPlatforms;

  const $ = id => document.getElementById(id);
  const BUDGET = 24000; // tokens: comfortably pasteable on every supported site
  const state = { tab: null, platform: null, capture: null, settings: null, allowPartial: false, busy: false, target: null };

  function show(name) {
    for (const s of ['loading', 'unsupported', 'error', 'ready']) $('state-' + s).hidden = s !== name;
  }
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const kfmt = n => n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n);

  /* ---------------- boot ---------------- */

  async function init() {
    B.initTheme();
    state.settings = await B.getSettings();
    applyUiMode(state.settings.uiMode);
    $('opt-user').checked = state.settings.includeUser;
    $('opt-meta').checked = state.settings.includeMeta;
    $('opt-num').checked = state.settings.numbered;
    $('turns-val').textContent = state.settings.lastTurns;

    // popup.html?tab=<id> opens the popup as a normal tab (debugging, screenshots).
    const forced = +new URLSearchParams(location.search).get('tab');
    state.tab = forced ? await chrome.tabs.get(forced) : await B.activeTab();
    state.platform = state.tab && detectPlatform(state.tab.url || '');
    if (!state.platform && state.tab && !state.tab.url) {
      try {
        const r = await chrome.tabs.sendMessage(state.tab.id, { type: 'baton:capture', quick: true });
        if (r && r.ok) { state.platform = detectPlatform(r.capture.url); state.capture = state.platform ? r.capture : null; }
      } catch (e) { /* not a supported page */ }
    }
    if (!state.platform) { renderUnsupported(); return; }

    let t = state.settings.handoffTarget;
    if (!byId(t) || t === state.platform.id) t = PLATFORMS.find(p => p.id !== state.platform.id).id;
    state.target = t;
    renderTargets();
    await scan(false);
  }

  function tile(p, opts) {
    const b = document.createElement('button');
    b.className = 'tile';
    b.style.setProperty('--c', p.color);
    const mono = document.createElement('span');
    mono.className = 'mono';
    mono.textContent = shortName(p)[0];
    const name = document.createElement('span');
    name.textContent = shortName(p);
    b.append(mono, name);
    if (opts && opts.same) {
      const s = document.createElement('span');
      s.className = 'same';
      s.textContent = 'new chat';
      b.append(s);
    }
    return b;
  }

  function renderUnsupported() {
    $('platform-chips').replaceChildren(...PLATFORMS.map(p => {
      const b = tile(p);
      b.title = 'Open ' + p.name;
      b.addEventListener('click', () => { chrome.tabs.create({ url: p.newChat }); window.close(); });
      return b;
    }));
    show('unsupported');
  }

  function renderTargets() {
    const wrap = $('targets');
    wrap.replaceChildren(...PLATFORMS.map(p => {
      const same = p.id === state.platform.id;
      const b = tile(p, { same });
      b.setAttribute('role', 'radio');
      b.dataset.id = p.id;
      b.title = same ? `${p.name}: a new chat, e.g. on another account` : p.name;
      b.addEventListener('click', () => pickTarget(p.id));
      return b;
    }));
    // arrow keys move between tiles, like a radio group
    wrap.addEventListener('keydown', e => {
      const ids = PLATFORMS.map(p => p.id);
      const i = ids.indexOf(state.target);
      const step = { ArrowRight: 1, ArrowDown: 5, ArrowLeft: -1, ArrowUp: -5 }[e.key];
      if (step == null) return;
      e.preventDefault();
      const next = ids[(i + step + ids.length) % ids.length];
      pickTarget(next);
      wrap.querySelector(`[data-id="${next}"]`).focus();
    });
    paintTarget();
  }

  async function pickTarget(id) {
    state.target = id;
    paintTarget();
    state.settings = await B.saveSettings({ handoffTarget: id });
  }

  function paintTarget() {
    const P = byId(state.target);
    document.querySelectorAll('#targets .tile').forEach(t => {
      const on = t.dataset.id === state.target;
      t.setAttribute('aria-checked', on);
      t.tabIndex = on ? 0 : -1;
    });
    document.documentElement.style.setProperty('--to', P.color);
    $('to-name').textContent = shortName(P);
    const same = P.id === state.platform.id;
    $('go-label').textContent = same ? `Move chat to a new ${shortName(P)} chat` : `Move chat to ${shortName(P)}`;
  }

  /* ---------------- capture ---------------- */

  // Live progress while ChatShift scrolls through a long chat.
  chrome.runtime.onMessage.addListener(msg => {
    if (!msg || msg.type !== 'baton:progress' || !state.busy) return;
    $('load-bar').style.width = Math.max(3, msg.pct) + '%';
    $('load-text').textContent = msg.phase === 'older' ? 'Loading older messages…'
      : `Reading the whole chat: ${plural(msg.count, 'message')} so far`;
  });

  async function scan(loadEarlier) {
    $('load-bar').style.width = '3%';
    $('load-text').textContent = 'Reading this chat…';
    show('loading');
    setBusy(true);
    try {
      state.capture = await B.captureTab(state.tab.id, { loadEarlier });
      render();
      if (loadEarlier) B.toast('Found ' + plural(state.capture.messages.length, 'message'));
    } catch (e) {
      $('error-text').textContent = friendlyError(e);
      show('error');
    } finally { setBusy(false); }
  }

  function friendlyError(e) {
    const m = String(e && e.message || e);
    if (/Cannot access|chrome:\/\//i.test(m)) return 'Chrome doesn’t let extensions read this page.';
    if (/Receiving end does not exist|Could not establish/i.test(m)) return 'Reload the chat tab, then open ChatShift again.';
    return m;
  }

  function render() {
    const cap = state.capture;
    const P = state.platform;
    document.documentElement.style.setProperty('--from', P.color);
    $('badge-name').textContent = shortName(P);
    $('chat-title').textContent = cap.title;
    $('chat-title').title = cap.title;
    const n = cap.messages.length;
    $('count').textContent = n ? plural(n, 'message') + ' found' : 'No messages found';
    const codeN = n ? R.codeFiles(cap.messages).length : 0;
    $('code-fact').hidden = !codeN;
    $('code-fact').textContent = plural(codeN, 'code file');
    $('warn-streaming').hidden = !cap.streaming || state.allowPartial;
    $('warn-incomplete').hidden = !(cap.possiblyIncomplete || n === 0);
    show('ready');
    const blocked = n === 0 || (cap.streaming && !state.allowPartial);
    document.querySelectorAll('[data-export]').forEach(b => { b.disabled = blocked || state.busy; });
    $('btn-select').disabled = n === 0 || state.busy;
    paintModeChips();
    updateFit();
  }

  function setBusy(b) {
    state.busy = b;
    document.querySelectorAll('[data-export], #btn-load-earlier, #btn-rescan, #btn-select').forEach(x => { x.disabled = b; });
    if (!b && state.capture) render();
  }

  /* ---------------- handoff ---------------- */

  function handoffMode() { return state.settings.uiMode === 'advanced' ? state.settings.handoffMode : 'smart'; }

  function buildHandoff() {
    const s = state.settings;
    const doc = R.prepare(state.capture, { includeUser: true, redactions: B.redactionRules(s), hideUrl: s.hideUrl });
    const mode = handoffMode();
    if (mode === 'smart') return R.smartHandoff(doc, { budget: BUDGET });
    const r = R.handoffPrompt(doc, { mode, lastTurns: s.lastTurns });
    return Object.assign(r, { mode });
  }

  function updateFit() {
    if (!state.capture || !state.capture.messages.length) { $('fit').hidden = true; return; }
    $('fit').hidden = false;
    const r = buildHandoff();
    const pct = Math.min(100, Math.round(r.tokens / BUDGET * 100));
    const bar = $('fit-bar');
    bar.style.width = Math.max(4, pct) + '%';
    bar.classList.toggle('over', r.tokens > BUDGET);
    const size = `About ${kfmt(r.tokens)} tokens. `;
    let msg;
    if (r.mode === 'full') msg = 'The whole chat goes over.';
    else if (r.mode === 'compact') msg = handoffMode() === 'smart'
      ? 'Long chat: every prompt and the latest code go over, older answers are shortened.'
      : 'Every prompt and the latest answer and code go over, older answers are shortened.';
    else msg = `The last ${plural(r.turns || state.settings.lastTurns, 'turn')} go over.`;
    if (r.tokens > BUDGET) msg += ' Some sites may turn a paste this long into a file.';
    $('fit-text').textContent = size + msg;
  }

  $('btn-handoff').addEventListener('click', async () => {
    if (!guard()) return;
    const { text } = buildHandoff();
    const lane = $('lane');
    lane.classList.add('running');
    $('btn-handoff').disabled = true;
    $('go-label').textContent = 'Passing it on…';
    try {
      const wait = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 750;
      await Promise.all([B.handoff(state.target, text), new Promise(r => setTimeout(r, wait))]);
      window.close();
    } catch (e) {
      lane.classList.remove('running');
      paintTarget();
      $('btn-handoff').disabled = false;
      B.toast('Couldn’t open the new chat: ' + e.message, 'err');
    }
  });

  $('btn-copy-prompt').addEventListener('click', async () => {
    if (!guard()) return;
    await navigator.clipboard.writeText(buildHandoff().text);
    B.toast('Prompt copied. Paste it into any AI.');
  });

  /* ---------------- saving ---------------- */

  function exportSettings() {
    const s = state.settings;
    return { includeUser: s.includeUser, includeMeta: s.includeMeta, numbered: s.numbered };
  }
  function prepared() {
    const s = state.settings;
    return R.prepare(state.capture, { includeUser: s.includeUser, redactions: B.redactionRules(s), hideUrl: s.hideUrl });
  }
  function guard() {
    if (!state.capture || !state.capture.messages.length) { B.toast('There’s nothing to save yet', 'err'); return false; }
    return true;
  }
  async function printCss() {
    try { return await (await fetch(chrome.runtime.getURL('print/print.css'))).text(); } catch (e) { return ''; }
  }

  $('btn-md').addEventListener('click', () => {
    if (!guard()) return;
    const doc = prepared();
    B.download(R.toMarkdown(doc, exportSettings()), R.baseName(doc) + '.md', 'text/markdown;charset=utf-8');
    B.toast('Markdown saved');
  });

  $('btn-pdf').addEventListener('click', async () => {
    if (!guard()) return;
    const id = await B.stash({ capture: state.capture, settings: state.settings, selectedIds: null, autoPrint: true });
    await B.openPage('print/print.html', id);
    window.close();
  });

  $('btn-zip').addEventListener('click', async () => {
    if (!guard()) return;
    const doc = prepared();
    const s = state.settings;
    const files = R.bundleFiles(doc, Object.assign(exportSettings(), { handoffMode: s.handoffMode === 'smart' ? 'compact' : s.handoffMode }), { css: await printCss() });
    B.download(new Blob([window.BatonZip.makeZip(files, doc.exportedAt)], { type: 'application/zip' }), R.baseName(doc) + '.zip');
    const code = files.filter(f => f.name.includes('/code/')).length;
    B.toast('ZIP saved' + (code ? ' with ' + plural(code, 'code file') : ''));
  });

  $('btn-notion').addEventListener('click', async () => {
    if (!guard()) return;
    const { html, text } = R.toNotion(prepared(), exportSettings());
    try { await B.copyRich(html, text); B.toast('Copied. Paste it into a Notion page.'); }
    catch (e) { B.toast('Clipboard blocked: ' + e.message, 'err'); }
  });

  $('btn-select').addEventListener('click', async () => {
    if (!state.capture) return;
    const id = await B.stash({ capture: state.capture, settings: state.settings, tabId: state.tab.id, selectedIds: null });
    await B.openPage('review/review.html', id);
    window.close();
  });

  /* ---------------- modes & options ---------------- */

  function applyUiMode(m) {
    const adv = m === 'advanced';
    document.body.dataset.mode = adv ? 'advanced' : 'simple';
    $('mode-simple').setAttribute('aria-selected', !adv);
    $('mode-advanced').setAttribute('aria-selected', adv);
  }
  for (const [id, m] of [['mode-simple', 'simple'], ['mode-advanced', 'advanced']]) {
    $(id).addEventListener('click', async () => {
      applyUiMode(m);
      state.settings = await B.saveSettings({ uiMode: m });
      updateFit();
    });
  }

  function paintModeChips() {
    const m = state.settings.handoffMode;
    document.querySelectorAll('#mode-chips button').forEach(b => b.setAttribute('aria-checked', b.dataset.mode === m));
    $('turns-row').hidden = m !== 'recent';
  }
  document.querySelectorAll('#mode-chips button').forEach(b => b.addEventListener('click', async () => {
    state.settings = await B.saveSettings({ handoffMode: b.dataset.mode });
    paintModeChips();
    updateFit();
  }));
  async function stepTurns(d) {
    const v = Math.min(50, Math.max(1, (state.settings.lastTurns || 4) + d));
    state.settings = await B.saveSettings({ lastTurns: v });
    $('turns-val').textContent = v;
    updateFit();
  }
  $('turns-minus').addEventListener('click', () => stepTurns(-1));
  $('turns-plus').addEventListener('click', () => stepTurns(1));

  for (const [id, key] of [['opt-user', 'includeUser'], ['opt-meta', 'includeMeta'], ['opt-num', 'numbered']]) {
    $(id).addEventListener('change', async e => { state.settings = await B.saveSettings({ [key]: e.target.checked }); });
  }

  $('btn-partial').addEventListener('click', () => { state.allowPartial = true; render(); });
  $('btn-rescan').addEventListener('click', () => scan(false));
  $('btn-load-earlier').addEventListener('click', () => scan(true));
  $('btn-retry').addEventListener('click', () => { state.capture = null; scan(false); });

  init().catch(e => { $('error-text').textContent = friendlyError(e); show('error'); });
})();
