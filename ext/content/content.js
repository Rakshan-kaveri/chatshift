/*
 * ChatShift — content script. Runs only on supported AI chat sites.
 * Captures the visible conversation on request, can scroll the chat to load
 * earlier turns, and fills a waiting handoff prompt into a new chat's
 * message box (it never presses Send).
 */
(function () {
  'use strict';
  if (window.__batonContentLoaded) return;
  window.__batonContentLoaded = true;

  const { detectPlatform } = window.BatonPlatforms;
  const { capture } = window.BatonExtract;

  const platform = () => detectPlatform(location.href);
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function visible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  }

  /** First match for the selectors, preferring one that is actually on screen. */
  function first(sels) {
    let fallback = null;
    for (const s of sels || []) {
      let els = [];
      try { els = Array.from(document.querySelectorAll(s)); } catch (e) { continue; }
      for (const el of els) { if (visible(el)) return el; if (!fallback) fallback = el; }
    }
    return fallback;
  }

  function scrollableAncestor(el) {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const st = getComputedStyle(n);
      if (/(auto|scroll)/.test(st.overflowY) && n.scrollHeight > n.clientHeight + 10) return n;
    }
    return document.scrollingElement || document.documentElement;
  }

  function findScroller(P) {
    const firstMsg = first((P.user || []).concat(P.assistant || []));
    if (firstMsg) return scrollableAncestor(firstMsg);
    const s = first(P.scroller);
    return s ? scrollableAncestor(s) : document.scrollingElement;
  }

  function progress(phase, pct, count) {
    try { chrome.runtime.sendMessage({ type: 'baton:progress', phase, pct, count }).catch(() => {}); } catch (e) { /* popup closed */ }
  }

  // Two animation frames, or 120 ms if the tab is in the background (frames pause there).
  const frame = () => Promise.race([new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))), sleep(120)]);

  /* The last full read, reused while the chat hasn't changed. */
  let cache = null;

  /**
   * Read the whole conversation, even on sites that only keep the turns near the
   * scroll position on the page (signed-in ChatGPT does this, and loads older turns
   * in batches when you reach the top).
   *  1. scroll to the top until no more older turns load;
   *  2. jump past everything on the page, collecting each turn once (merged by id);
   *  3. put the reader back where they were.
   */
  async function sweep() {
    const P = platform();
    const quick = capture(document, P);
    if (!P) return quick;
    const scroller = findScroller(P);
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight * 1.15) { cache = null; return quick; }

    const lastQuick = quick.messages[quick.messages.length - 1];
    if (cache && cache.url === location.href && lastQuick && cache.lastId === lastQuick.id && Date.now() - cache.at < 15 * 60 * 1000) {
      return Object.assign({}, cache.capture, { streaming: quick.streaming, fromCache: true });
    }

    const fromBottom = scroller.scrollHeight - scroller.scrollTop;
    const startedAt = Date.now();

    // 1. Older turns
    // Done only when the page stopped growing AND is still at the very top: sites move the
    // scroll position down when an older batch arrives, to keep the reader's place.
    let lastH = -1, stable = 0;
    while (Date.now() - startedAt < 45000) {
      scroller.scrollTop = 0;
      await sleep(450);
      const atTop = scroller.scrollTop <= 2;
      if (atTop && scroller.scrollHeight === lastH) { if (++stable >= (document.hidden ? 5 : 3)) break; } else stable = 0;
      lastH = scroller.scrollHeight;
      progress('older', 0, 0);
    }
    scroller.scrollTop = 0;
    await frame();

    // 2. Walk down
    const byId = new Map();
    let top = null, last = null;
    const add = () => {
      const cap = capture(document, P);
      if (!top && cap.messages.length) top = cap;
      last = cap;
      for (const m of cap.messages) {
        const prev = byId.get(m.id);
        if (!prev || JSON.stringify(m.blocks).length > JSON.stringify(prev.blocks).length) byId.set(m.id, m);
      }
    };
    for (let guard = 0; guard < 3000 && Date.now() - startedAt < 180000; guard++) {
      add();
      const max = scroller.scrollHeight - scroller.clientHeight;
      progress('reading', Math.min(99, Math.round(scroller.scrollTop / Math.max(1, max) * 100)), byId.size);
      if (scroller.scrollTop >= max - 4) break;
      // Jump to just above the bottom of the last turn on the page: nothing between is skipped.
      const items = window.BatonExtract.messageItems(document, P);
      let next = scroller.scrollTop + scroller.clientHeight * 0.8;
      if (items.length) {
        const base = scroller.getBoundingClientRect().top;
        const r = items[items.length - 1].el.getBoundingClientRect();
        next = Math.max(next, scroller.scrollTop + (r.bottom - base) - 40);
      }
      scroller.scrollTop = Math.min(max, next);
      await frame();
      await sleep(60);
    }
    await frame();
    await sleep(150);
    add();

    // 3. Back to where the reader was (measured from the bottom, since older turns may have loaded above)
    scroller.scrollTop = scroller.scrollHeight - fromBottom;

    const messages = Array.from(byId.values());
    const result = Object.assign({}, last || quick, {
      messages,
      title: (top || last || quick).title, // read at the top, where the first prompt is on screen
      swept: true,
      possiblyIncomplete: !!(messages[0] && messages[0].role === 'assistant')
    });
    const lastMsg = messages[messages.length - 1];
    cache = lastMsg ? { url: location.href, lastId: lastMsg.id, at: Date.now(), capture: result } : null;
    progress('done', 100, messages.length);
    return result;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('baton:')) return false;
    if (msg.type === 'baton:ping') { sendResponse({ ok: true }); return false; }
    if (msg.type === 'baton:capture' && msg.quick) {
      try { sendResponse({ ok: true, capture: capture(document, platform()) }); }
      catch (e) { sendResponse({ ok: false, error: String(e && e.message || e) }); }
      return false;
    }
    if (msg.type === 'baton:capture' || msg.type === 'baton:loadEarlier') {
      // One sweep at a time, even if the popup and review tab ask together.
      const run = window.__batonSweep || (window.__batonSweep = sweep().finally(() => { window.__batonSweep = null; }));
      run.then(c => sendResponse({ ok: true, capture: c }))
        .catch(e => sendResponse({ ok: false, error: String(e && e.message || e) }));
      return true;
    }
    return false;
  });

  /* ---------------- handoff: fill the composer in a new chat ---------------- */

  function setTextareaValue(el, text) {
    const proto = Object.getPrototypeOf(el);
    const desc = Object.getOwnPropertyDescriptor(proto, 'value') || Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    desc.set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function fillContentEditable(el, text) {
    el.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    // A synthetic paste keeps line breaks in ProseMirror / Quill editors.
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      const ok = el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      if (!ok || (el.innerText || '').trim().length > Math.min(20, text.length / 2)) return true;
    } catch (e) { /* fall through */ }
    return document.execCommand('insertText', false, text);
  }

  function toast(text) {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'closed' });
    const box = document.createElement('div');
    box.textContent = text;
    box.setAttribute('style', 'position:fixed;z-index:2147483647;left:50%;bottom:28px;transform:translateX(-50%);' +
      'background:#0F172A;color:#E2E8F0;border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:12px 16px;' +
      'font:500 13px/1.4 system-ui,-apple-system,Segoe UI,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.35);max-width:440px;text-align:center');
    shadow.appendChild(box);
    document.documentElement.appendChild(host);
    setTimeout(() => host.remove(), 6000);
  }

  async function tryHandoff() {
    let res;
    try { res = await chrome.runtime.sendMessage({ type: 'baton:handoff-pending' }); } catch (e) { return; }
    if (!res || !res.text) return;
    const P = platform();
    const started = Date.now();
    let box = null;
    while (!box && Date.now() - started < 20000) {
      box = first(P && P.composer);
      if (!box) await sleep(400);
    }
    if (!box) { toast('ChatShift: your handoff prompt is on the clipboard — press Ctrl+V (⌘V on Mac) in the message box.'); return; }
    await sleep(500); // let the editor finish mounting
    let ok = false;
    try {
      if (box.tagName === 'TEXTAREA' || box.tagName === 'INPUT') { box.focus(); setTextareaValue(box, res.text); ok = true; }
      else ok = fillContentEditable(box, res.text);
    } catch (e) { ok = false; }
    chrome.runtime.sendMessage({ type: 'baton:handoff-done' }).catch(() => {});
    toast(ok ? 'ChatShift: context added. Check it, then press Send.'
      : 'ChatShift: could not type into this box — the prompt is on your clipboard, press Ctrl+V (⌘V on Mac).');
  }

  tryHandoff();
})();
