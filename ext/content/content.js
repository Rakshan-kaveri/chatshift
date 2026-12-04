/*
 * Baton — content script. Runs only on supported AI chat sites.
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

  /** Scroll to the top until no more turns load (or ~30 s pass). */
  async function loadEarlier(onProgress) {
    const P = platform();
    if (!P) return capture(document, null);
    const scroller = findScroller(P);
    const startTop = scroller.scrollTop;
    let lastCount = -1, stable = 0;
    const started = Date.now();
    while (Date.now() - started < 30000) {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event('scroll'));
      await sleep(900);
      const n = capture(document, P).messages.length;
      if (onProgress) onProgress(n);
      if (n === lastCount && scroller.scrollTop <= 2) { if (++stable >= 3) break; } else stable = 0;
      lastCount = n;
    }
    const result = capture(document, P);
    // Return the user to where they were reading.
    scroller.scrollTop = startTop || scroller.scrollHeight;
    result.loadedEarlier = true;
    return result;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('baton:')) return false;
    if (msg.type === 'baton:ping') { sendResponse({ ok: true }); return false; }
    if (msg.type === 'baton:capture') {
      try { sendResponse({ ok: true, capture: capture(document, platform()) }); }
      catch (e) { sendResponse({ ok: false, error: String(e && e.message || e) }); }
      return false;
    }
    if (msg.type === 'baton:loadEarlier') {
      loadEarlier().then(c => sendResponse({ ok: true, capture: c }))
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
    if (!box) { toast('Baton: your handoff prompt is on the clipboard — press Ctrl+V (⌘V on Mac) in the message box.'); return; }
    await sleep(500); // let the editor finish mounting
    let ok = false;
    try {
      if (box.tagName === 'TEXTAREA' || box.tagName === 'INPUT') { box.focus(); setTextareaValue(box, res.text); ok = true; }
      else ok = fillContentEditable(box, res.text);
    } catch (e) { ok = false; }
    chrome.runtime.sendMessage({ type: 'baton:handoff-done' }).catch(() => {});
    toast(ok ? 'Baton: context added. Check it, then press Send.'
      : 'Baton: could not type into this box — the prompt is on your clipboard, press Ctrl+V (⌘V on Mac).');
  }

  tryHandoff();
})();
