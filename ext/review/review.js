(async () => {
  'use strict';
  const R = window.BatonRender;
  const B = window.BatonBridge;
  const { PLATFORMS, byId } = window.BatonPlatforms;
  const $ = id => document.getElementById(id);

  const id = decodeURIComponent(location.hash.slice(1));
  const payload = id ? await B.unstash(id) : null;
  if (!payload) {
    document.body.textContent = 'This review has expired. Open Baton on the chat again.';
    return;
  }

  const st = {
    capture: payload.capture,
    tabId: payload.tabId,
    settings: Object.assign({}, B.DEFAULTS, payload.settings || {}, await B.getSettings()),
    selected: new Set(payload.selectedIds || payload.capture.messages.map(m => m.id)),
    lastClicked: null,
    allowPartial: false,
    renames: new Map(),       // code file key → user filename
    handoffEdited: false
  };

  /* ---------------- derived data ---------------- */

  function selectedIds() { return st.capture.messages.filter(m => st.selected.has(m.id)).map(m => m.id); }

  function rules() { return B.redactionRules(st.settings); }

  function doc(extra) {
    return R.prepare(st.capture, Object.assign({
      selectedIds: selectedIds(),
      includeUser: st.settings.includeUser,
      redactions: rules(),
      hideUrl: st.settings.hideUrl,
      title: $('title').value.trim() || st.capture.title
    }, extra || {}));
  }

  function exportSettings() {
    return { includeUser: st.settings.includeUser, includeMeta: st.settings.includeMeta, numbered: st.settings.numbered, handoffMode: st.settings.handoffMode };
  }

  function codeFiles(d) {
    const files = R.codeFiles(d.messages).map((f, i) => {
      const key = f.messageId + '#' + i;
      return Object.assign({}, f, { key, name: st.renames.get(key) || f.name });
    });
    return R.dedupeNames(files);
  }

  /* ---------------- list ---------------- */

  function renderList() {
    const list = $('list');
    const frag = document.createDocumentFragment();
    st.capture.messages.forEach((m, idx) => {
      const li = document.createElement('li');
      li.className = 'item ' + m.role + (st.selected.has(m.id) ? ' on' : '');
      li.dataset.id = m.id;
      li.dataset.idx = idx;

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = st.selected.has(m.id);
      cb.setAttribute('aria-label', (m.role === 'user' ? 'Your message ' : 'Answer ') + (idx + 1));

      const text = document.createElement('div');
      const who = document.createElement('div');
      who.className = 'who';
      who.textContent = m.role === 'user' ? 'You' : st.capture.platformName;
      const line = document.createElement('div');
      line.className = 'line';
      line.textContent = R.firstLine(m.blocks) || '(empty)';
      text.append(who, line);

      li.append(cb, text);
      if (m.role === 'user') {
        const pair = document.createElement('button');
        pair.className = 'pair';
        pair.title = 'Select this question and its answer';
        pair.setAttribute('aria-label', 'Select question and answer');
        pair.textContent = '⧉';
        li.append(pair);
      } else li.append(document.createElement('span'));
      frag.append(li);
    });
    list.replaceChildren(frag);
  }

  $('list').addEventListener('click', e => {
    const li = e.target.closest('.item');
    if (!li) return;
    const idx = +li.dataset.idx;
    const msgs = st.capture.messages;
    if (e.target.closest('.pair')) {
      const ids = [msgs[idx].id];
      for (let i = idx + 1; i < msgs.length && msgs[i].role !== 'user'; i++) ids.push(msgs[i].id);
      const allOn = ids.every(x => st.selected.has(x));
      ids.forEach(x => allOn ? st.selected.delete(x) : st.selected.add(x));
      st.lastClicked = idx;
      update();
      return;
    }
    const m = msgs[idx];
    const turnOn = e.target.tagName === 'INPUT' ? e.target.checked : !st.selected.has(m.id);
    if (e.shiftKey && st.lastClicked != null) {
      const [a, b] = [Math.min(st.lastClicked, idx), Math.max(st.lastClicked, idx)];
      for (let i = a; i <= b; i++) turnOn ? st.selected.add(msgs[i].id) : st.selected.delete(msgs[i].id);
    } else {
      turnOn ? st.selected.add(m.id) : st.selected.delete(m.id);
    }
    st.lastClicked = idx;
    update();
  });
  // Shift-click on a label would otherwise select page text.
  $('list').addEventListener('mousedown', e => { if (e.shiftKey) e.preventDefault(); });

  function quick(fn) { st.selected = new Set(fn(st.capture.messages)); st.lastClicked = null; update(); }
  $('q-all').onclick = () => quick(ms => ms.map(m => m.id));
  $('q-clear').onclick = () => quick(() => []);
  $('q-answers').onclick = () => quick(ms => ms.filter(m => m.role !== 'user').map(m => m.id));
  $('q-latest').onclick = () => quick(ms => {
    const i = ms.map(m => m.role).lastIndexOf('assistant');
    return i < 0 ? [] : [ms[i].id];
  });
  $('q-lastqa').onclick = () => quick(ms => {
    const u = ms.map(m => m.role).lastIndexOf('user');
    return u < 0 ? ms.slice(-1).map(m => m.id) : ms.slice(u).map(m => m.id);
  });

  /* ---------------- update everything from one place ---------------- */

  let previewTimer = null;
  function update() {
    const msgs = st.capture.messages;
    const n = msgs.filter(m => st.selected.has(m.id)).length;
    $('sel-count').textContent = `${n} of ${msgs.length} message${msgs.length === 1 ? '' : 's'} selected`;
    document.querySelectorAll('.item').forEach(li => {
      const on = st.selected.has(li.dataset.id);
      li.classList.toggle('on', on);
      li.querySelector('input').checked = on;
    });
    const blocked = n === 0 || (st.capture.streaming && !st.allowPartial);
    document.querySelectorAll('[data-needs-sel], #code-zip').forEach(b => { b.disabled = blocked; });
    $('banner-stream').hidden = !st.capture.streaming || st.allowPartial;
    $('banner-incomplete').hidden = !st.capture.possiblyIncomplete;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(renderPanes, 60);
  }

  function renderPanes() {
    const d = doc();
    const opts = exportSettings();
    // Preview is built from the same prepared data every exporter uses; all values are escaped.
    $('preview').innerHTML = d.messages.length ? R.toHTML(d, opts) : '<p class="muted">Select at least one message to preview the export.</p>';
    renderCode(d);
    if (!st.handoffEdited) renderHandoff(doc({ includeUser: true }));
  }

  /* ---------------- code files ---------------- */

  function renderCode(d) {
    const files = codeFiles(d);
    $('code-count').textContent = files.length;
    $('code-summary').textContent = files.length
      ? `${files.length} file${files.length === 1 ? '' : 's'} found in the selected messages. Rename before downloading if you like.`
      : 'No code blocks in the selected messages.';
    $('code-zip').hidden = files.length === 0;
    const ul = $('code-list');
    const focused = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.key;
    ul.replaceChildren(...files.map(f => {
      const li = document.createElement('li');
      li.className = 'code-item';
      const top = document.createElement('div');
      top.className = 'code-top';
      const inp = document.createElement('input');
      inp.value = f.name;
      inp.dataset.key = f.key;
      inp.setAttribute('aria-label', 'File name');
      inp.addEventListener('change', () => {
        const v = R.sanitizeFilename(inp.value, f.name);
        st.renames.set(f.key, v);
        renderCode(doc());
      });
      const lang = document.createElement('span');
      lang.className = 'lang';
      lang.textContent = f.lang;
      const dl = document.createElement('button');
      dl.className = 'btn small';
      dl.textContent = 'Download';
      dl.addEventListener('click', () => {
        B.download(f.text.endsWith('\n') ? f.text : f.text + '\n', f.name, 'text/plain;charset=utf-8');
        B.toast('Saved ' + f.name, 'ok');
      });
      top.append(inp, lang, dl);
      const pre = document.createElement('pre');
      pre.textContent = f.preview; // textContent: code is never parsed as HTML
      li.append(top, pre);
      return li;
    }));
    if (focused) { const el = ul.querySelector(`input[data-key="${CSS.escape(focused)}"]`); if (el) el.focus(); }
  }

  $('code-zip').addEventListener('click', () => {
    const d = doc();
    const files = codeFiles(d).map(f => ({ name: f.name, data: f.text.endsWith('\n') ? f.text : f.text + '\n' }));
    if (!files.length) return;
    B.download(new Blob([window.BatonZip.makeZip(files)], { type: 'application/zip' }), R.slug(d.title) + '_code.zip');
    B.toast('ZIP with ' + files.length + ' files downloaded', 'ok');
  });

  /* ---------------- handoff ---------------- */

  function fillTargets() {
    const sel = $('h-target');
    sel.replaceChildren(...PLATFORMS.map(p => {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.id === st.capture.platform ? p.name + ' (new chat / other account)' : p.name;
      return o;
    }));
    let t = st.settings.handoffTarget;
    if (!byId(t) || t === st.capture.platform) t = (PLATFORMS.find(p => p.id !== st.capture.platform) || PLATFORMS[0]).id;
    sel.value = t;
    $('h-mode').value = st.settings.handoffMode;
    $('h-turns').value = st.settings.lastTurns;
  }

  function renderHandoff(d) {
    $('h-turns-wrap').hidden = $('h-mode').value !== 'recent';
    const res = R.handoffPrompt(d || doc({ includeUser: true }), { mode: $('h-mode').value, lastTurns: +$('h-turns').value || 4 });
    $('h-text').value = res.text;
    showTokens();
  }
  function showTokens() {
    const t = R.estimateTokens($('h-text').value);
    $('h-tokens').textContent = '≈ ' + t.toLocaleString() + ' tokens' + (t > 30000 ? ' · large: some sites turn long pastes into an attachment or reject them. Try Compact.' : '');
  }
  $('h-text').addEventListener('input', () => { st.handoffEdited = true; showTokens(); });
  for (const elId of ['h-mode', 'h-turns']) {
    $(elId).addEventListener('change', async () => {
      st.handoffEdited = false;
      st.settings = await B.saveSettings({ handoffMode: $('h-mode').value, lastTurns: +$('h-turns').value || 4 });
      renderHandoff(doc({ includeUser: true }));
    });
  }
  $('h-copy').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('h-text').value);
    B.toast('Prompt copied', 'ok');
  });
  $('h-go').addEventListener('click', async () => {
    const target = $('h-target').value;
    await B.saveSettings({ handoffTarget: target });
    await B.handoff(target, $('h-text').value);
  });

  /* ---------------- exports ---------------- */

  function ready() {
    if (!selectedIds().length) { B.toast('Select at least one message', 'err'); return false; }
    return true;
  }

  $('x-md').addEventListener('click', () => {
    if (!ready()) return;
    const d = doc();
    B.download(R.toMarkdown(d, exportSettings()), R.baseName(d) + '.md', 'text/markdown;charset=utf-8');
    B.toast('Markdown downloaded', 'ok');
  });

  $('x-pdf').addEventListener('click', async () => {
    if (!ready()) return;
    const pid = await B.stash({
      capture: st.capture, settings: st.settings, selectedIds: selectedIds(), redactions: rules(),
      title: $('title').value.trim() || st.capture.title, autoPrint: false
    });
    B.openPage('print/print.html', pid);
  });

  $('x-notion').addEventListener('click', async () => {
    if (!ready()) return;
    const { html, text } = R.toNotion(doc(), exportSettings());
    await B.copyRich(html, text);
    B.toast('Copied! Paste directly into Notion (Ctrl/⌘ + V)', 'ok');
  });

  $('x-zip').addEventListener('click', async () => {
    if (!ready()) return;
    const d = doc();
    let css = '';
    try { css = await (await fetch(chrome.runtime.getURL('print/print.css'))).text(); } catch (e) { /* offline html stays unstyled */ }
    const files = R.bundleFiles(d, exportSettings(), { css, codeFiles: codeFiles(d) });
    B.download(new Blob([window.BatonZip.makeZip(files, d.exportedAt)], { type: 'application/zip' }), R.baseName(d) + '.zip');
    B.toast('ZIP downloaded', 'ok');
  });

  /* ---------------- rescan ---------------- */

  async function rescan(loadEarlier) {
    if (st.tabId == null) { B.toast('Original tab is gone. Open Baton there again.', 'err'); return; }
    B.toast(loadEarlier ? 'Loading earlier messages… keep the chat tab open' : 'Rescanning…');
    try {
      const cap = await B.captureTab(st.tabId, { loadEarlier });
      const before = new Set(st.capture.messages.map(m => m.id));
      const wasAll = st.selected.size === st.capture.messages.length;
      st.capture = cap;
      // keep the user's choices; new messages join the selection only if everything was selected
      const now = new Set();
      cap.messages.forEach(m => { if (st.selected.has(m.id) || (wasAll && !before.has(m.id))) now.add(m.id); });
      st.selected = now;
      await B.restash(id, Object.assign({}, payload, { capture: cap }));
      renderList();
      update();
      B.toast(`${cap.messages.length} messages found`, 'ok');
    } catch (e) { B.toast('Rescan failed: ' + e.message, 'err'); }
  }
  $('b-rescan').onclick = () => rescan(false);
  $('b-rescan2').onclick = () => rescan(false);
  $('b-load').onclick = () => rescan(true);
  $('b-partial').onclick = () => { st.allowPartial = true; update(); };

  /* ---------------- redaction & options ---------------- */

  const bind = (elId, key) => {
    $(elId).checked = !!st.settings[key];
    $(elId).addEventListener('change', async e => { st.settings = await B.saveSettings({ [key]: e.target.checked }); st.handoffEdited = false; update(); });
  };
  bind('r-emails', 'redactEmails'); bind('r-phones', 'redactPhones'); bind('r-keys', 'redactKeys'); bind('r-url', 'hideUrl');
  bind('o-user', 'includeUser'); bind('o-meta', 'includeMeta'); bind('o-num', 'numbered');

  function renderRules() {
    const ul = $('r-list');
    ul.replaceChildren(...(st.settings.customRedactions || []).map((r, i) => {
      const li = document.createElement('li');
      const span = document.createElement('span');
      const a = document.createElement('code'); a.textContent = r.find;
      const b = document.createElement('code'); b.textContent = r.replace;
      span.append(a, ' → ', b);
      const x = document.createElement('button');
      x.className = 'btn small'; x.textContent = 'Remove';
      x.onclick = async () => {
        const list = st.settings.customRedactions.slice(); list.splice(i, 1);
        st.settings = await B.saveSettings({ customRedactions: list });
        st.handoffEdited = false; renderRules(); update();
      };
      li.append(span, x);
      return li;
    }));
  }
  $('r-add').addEventListener('click', async () => {
    const find = $('r-find').value;
    if (!find.trim()) return;
    const list = (st.settings.customRedactions || []).concat([{ find, replace: $('r-rep').value }]);
    st.settings = await B.saveSettings({ customRedactions: list });
    $('r-find').value = '';
    st.handoffEdited = false;
    renderRules(); update();
  });
  $('r-find').addEventListener('keydown', e => { if (e.key === 'Enter') $('r-add').click(); });
  if ((st.settings.customRedactions || []).length || st.settings.redactEmails || st.settings.redactPhones) $('redact-panel').open = true;

  $('title').addEventListener('input', () => { clearTimeout(previewTimer); previewTimer = setTimeout(renderPanes, 200); });

  /* ---------------- tabs ---------------- */

  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(x => { x.classList.toggle('active', x === t); x.setAttribute('aria-selected', x === t); });
    for (const p of ['preview', 'code', 'handoff']) $('pane-' + p).hidden = p !== t.dataset.tab;
  }));

  /* ---------------- boot ---------------- */

  const P = byId(st.capture.platform);
  $('src-badge').textContent = (P ? P.name : st.capture.platformName);
  if (P) { $('src-badge').style.borderColor = P.color; $('src-badge').style.color = '#fff'; }
  $('title').value = st.capture.title;
  document.title = 'Baton · ' + st.capture.title;
  fillTargets();
  renderRules();
  renderList();
  update();
})();
