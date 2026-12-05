// Runs the real popup, review and print pages in jsdom against a mocked chrome.* API.
const fs = require('fs'); const path = require('path'); const assert = require('assert');
const { JSDOM } = require('jsdom');
const { load } = require('./load');
const EXT = path.join(__dirname, '..', 'ext');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function makeChrome(capture, store) {
  const log = { created: [], runtime: [], clipboard: [], downloads: [] };
  const area = obj => ({
    async get(k) { if (k == null) return { ...obj }; const ks = Array.isArray(k) ? k : [k]; const o = {}; ks.forEach(x => { if (x in obj) o[x] = JSON.parse(JSON.stringify(obj[x])); }); return o; },
    async set(o) { Object.assign(obj, JSON.parse(JSON.stringify(o))); },
    async remove(k) { delete obj[k]; }
  });
  const chrome = {
    storage: { local: area(store.local), session: area(store.session) },
    tabs: {
      async query() { return [{ id: 7, url: capture.url }]; },
      async sendMessage(id, msg) { return msg.type === 'baton:ping' ? { ok: true } : { ok: true, capture: JSON.parse(JSON.stringify(capture)) }; },
      async create(o) { log.created.push(o.url); return { id: 99 }; }
    },
    runtime: { getURL: p => 'chrome-extension://baton/' + p, async sendMessage(m) { log.runtime.push(m); return { ok: true }; }, onMessage: { addListener(fn) { log.listeners = (log.listeners || []).concat(fn); } } },
    scripting: { async executeScript() { return []; } }
  };
  return { chrome, log };
}

async function openPage(rel, hash, capture, store) {
  const file = path.join(EXT, rel);
  const html = fs.readFileSync(file, 'utf8');
  const dom = new JSDOM(html, { url: 'chrome-extension://baton/' + rel + (hash ? '#' + hash : ''), runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const { chrome, log } = makeChrome(capture, store);
  w.chrome = chrome;
  w.TextEncoder = TextEncoder;
  w.close = () => { log.closed = true; };
  w.print = () => { log.printed = (log.printed || 0) + 1; };
  w.ClipboardItem = class { constructor(items) { this.items = items; } };
  Object.defineProperty(w.navigator, 'clipboard', { value: { async write(i) { log.clipboard.push(i); }, async writeText(t) { log.clipboard.push(t); } } });
  w.fetch = async () => ({ text: async () => 'body{color:#000}' });
  w.CSS = w.CSS || { escape: s => s };
  const blobs = new Map(); let n = 0;
  w.URL.createObjectURL = b => { const u = 'blob:' + (++n); blobs.set(u, b); return u; };
  w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = function () { if (this.download) log.downloads.push({ name: this.download, blob: blobs.get(this.href) }); };
  const errors = [];
  w.addEventListener('error', e => errors.push(e.message));
  w.addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
  for (const s of Array.from(w.document.querySelectorAll('script[src]'))) {
    const src = path.join(path.dirname(file), s.getAttribute('src'));
    try { w.eval(fs.readFileSync(src, 'utf8') + '\n//# sourceURL=' + src); } catch (e) { errors.push(e.stack); }
  }
  await sleep(150);
  return { w, $: id => w.document.getElementById(id), log, errors };
}

function blobText(w, blob) {
  return new Promise(res => { const r = new w.FileReader(); r.onload = () => res(r.result); r.readAsText(blob); });
}

module.exports = async function (test) {
  const results = require('./run').results;
  const atest = async (name, fn) => {
    try { await fn(); results.push([name, 'PASS', '']); } catch (e) { results.push([name, 'FAIL', String(e.message).split('\n')[0]]); }
  };
  const { cap } = load('chatgpt.html', 'https://chatgpt.com/c/abc');

  await atest('Popup: badge, "messages found" count, streaming gate, MD/ZIP/Notion/handoff work', async () => {
    const store = { local: {}, session: {} };
    const p = await openPage('popup/popup.html', '', cap, store);
    assert.deepStrictEqual(p.errors, []);
    assert(!p.$('state-ready').hidden, 'not ready');
    assert.strictEqual(p.$('badge-name').textContent, 'ChatGPT');
    assert.strictEqual(p.w.document.documentElement.dataset.theme, 'dark', 'dark should be the default');
    p.$('theme-btn').click(); await sleep(20);
    assert.strictEqual(p.w.document.documentElement.dataset.theme, 'light');
    assert.strictEqual(store.local.settings.theme, 'light', 'theme choice not saved');
    p.$('theme-btn').click(); await sleep(20);
    assert.strictEqual(store.local.settings.theme, 'dark');
    assert.strictEqual(p.$('count').textContent, '4 messages found');
    assert.strictEqual(p.$('code-fact').textContent, '4 code files');
    assert(!p.$('warn-streaming').hidden && p.$('btn-md').disabled, 'streaming gate missing');
    p.$('btn-partial').click(); await sleep(20);
    assert(!p.$('btn-md').disabled);
    p.$('btn-md').click(); await sleep(20);
    const md = p.log.downloads[0];
    assert(/^Java-vs-Python-vs-C_\d{4}-\d\d-\d\d_\d{4}\.md$/.test(md.name), md.name);
    assert((await blobText(p.w, md.blob)).includes('public class HelloWorld'));
    p.$('btn-zip').click(); await sleep(50);
    assert(p.log.downloads[1].name.endsWith('.zip'));
    p.$('btn-notion').click(); await sleep(20);
    assert(p.log.clipboard.length === 1 && p.log.clipboard[0][0].items['text/html']);
    // Simple mode: advanced controls hidden, smart context, one button
    assert.strictEqual(p.w.document.body.dataset.mode, 'simple');
    assert(/About \d+ tokens\. The whole chat goes over\./.test(p.$('fit-text').textContent), p.$('fit-text').textContent);
    p.w.document.querySelector('#targets [data-id="gemini"]').click(); await sleep(20);
    assert.strictEqual(p.$('go-label').textContent, 'Move chat to Gemini');
    assert.strictEqual(p.$('to-name').textContent, 'Gemini');
    assert.strictEqual(store.local.settings.handoffTarget, 'gemini');
    p.$('btn-handoff').click(); await sleep(900);
    assert(p.$('lane').classList.contains('running'), 'baton did not run');
    const h = p.log.runtime.find(m => m.type === 'baton:open-handoff');
    assert(h && h.url === 'https://gemini.google.com/app' && h.text.includes('=== CONVERSATION SO FAR ==='));
    assert(p.log.closed, 'popup should close after handing off');
    // Advanced mode: pick a context mode, persisted
    p.$('mode-advanced').click(); await sleep(20);
    assert.strictEqual(store.local.settings.uiMode, 'advanced');
    p.w.document.querySelector('#mode-chips [data-mode="recent"]').click(); await sleep(20);
    assert(!p.$('turns-row').hidden && /last 4 turns/i.test(p.$('fit-text').textContent), p.$('fit-text').textContent);
    p.$('turns-minus').click(); await sleep(20);
    assert.strictEqual(store.local.settings.lastTurns, 3);
    p.$('opt-num').click(); await sleep(20);
    assert.strictEqual(store.local.settings.numbered, true, 'setting not persisted');
  });

  await atest('Popup: unsupported site shows empty state', async () => {
    const other = Object.assign({}, cap, { url: 'https://example.com/' });
    const p = await openPage('popup/popup.html', '', other, { local: {}, session: {} });
    assert(!p.$('state-unsupported').hidden && p.$('state-ready').hidden);
    assert(p.$('platform-chips').children.length >= 10);
    p.$('platform-chips').children[1].click(); await sleep(20);
    assert(p.log.created.includes('https://claude.ai/new'), 'tile should open a new chat');
  });

  await atest('Review tab: selection presets, shift-range, pair, live count, preview, code files, empty gate', async () => {
    const store = { local: {}, session: { 'capture:t1': { capture: Object.assign({}, cap, { streaming: false }), settings: {}, tabId: 7 } } };
    const r = await openPage('review/review.html', 't1', cap, store);
    assert.deepStrictEqual(r.errors, []);
    await sleep(120);
    assert.strictEqual(r.$('sel-count').textContent, '4 of 4 messages selected');
    assert.strictEqual(r.$('code-count').textContent, '4');
    r.$('q-latest').click(); await sleep(120);
    assert.strictEqual(r.$('sel-count').textContent, '1 of 4 messages selected');
    assert(!r.$('preview').textContent.includes('three versions') && r.$('preview').textContent.includes('Math'));
    assert.strictEqual(r.$('preview').querySelectorAll('script').length, 0);
    assert.strictEqual(r.$('code-count').textContent, '1');
    r.$('q-clear').click(); await sleep(100);
    assert(r.$('x-md').disabled && r.$('x-zip').disabled, 'export not disabled on empty selection');
    const items = r.w.document.querySelectorAll('.item');
    items[0].querySelector('.pair').click(); await sleep(100);
    assert.strictEqual(r.$('sel-count').textContent, '2 of 4 messages selected');
    r.$('q-clear').click(); await sleep(50);
    items[0].dispatchEvent(new r.w.MouseEvent('click', { bubbles: true }));
    items[2].dispatchEvent(new r.w.MouseEvent('click', { bubbles: true, shiftKey: true })); await sleep(120);
    assert.strictEqual(r.$('sel-count').textContent, '3 of 4 messages selected');
    r.$('q-all').click(); await sleep(120);
    const inp = r.w.document.querySelector('#code-list input');
    inp.value = 'Main.java'; inp.dispatchEvent(new r.w.Event('change')); await sleep(20);
    assert.strictEqual(r.w.document.querySelector('#code-list input').value, 'Main.java');
    r.$('code-zip').click(); await sleep(30);
    assert(r.log.downloads.at(-1).name.endsWith('_code.zip'));
    r.$('r-emails').click(); await sleep(150);
    assert(!r.$('preview').textContent.includes('rakshan@example.com') && r.$('preview').textContent.includes('[email]'));
    assert(!r.$('h-text').value.includes('rakshan@example.com'));
    r.$('x-md').click(); await sleep(20);
    const txt = await blobText(r.w, r.log.downloads.at(-1).blob);
    assert(txt.includes('[email]') && !txt.includes('rakshan@'));
    r.$('x-pdf').click(); await sleep(30);
    assert(r.log.created.some(u => u.includes('print/print.html#')));
  });

  await atest('Print preview: renders selection, A4/Letter switch, no auto-print in review flow', async () => {
    const store = { local: {}, session: { 'capture:p1': { capture: cap, settings: {}, selectedIds: ['a:a2'], autoPrint: false } } };
    const pr = await openPage('print/print.html', 'p1', cap, store);
    await sleep(50);
    assert.deepStrictEqual(pr.errors, []);
    assert(pr.$('doc').querySelector('.sources') && !pr.$('doc').textContent.includes('three versions'));
    assert(!pr.log.printed, 'auto-printed');
    pr.$('size').value = 'Letter'; pr.$('size').dispatchEvent(new pr.w.Event('change')); await sleep(10);
    assert(pr.$('page-size').textContent.includes('Letter'));
    pr.$('save').click();
    assert.strictEqual(pr.log.printed, 1);
    const store2 = { local: {}, session: { 'capture:p2': { capture: cap, settings: {}, autoPrint: true } } };
    const pr2 = await openPage('print/print.html', 'p2', cap, store2);
    await sleep(400);
    assert.strictEqual(pr2.log.printed, 1, 'quick export should open the print dialog');
  });

  await atest('Content script: handoff fills a textarea composer without sending', async () => {
    const dom = new JSDOM('<form><textarea id="chat-input"></textarea><button type="submit">Send</button></form>', { url: 'https://chat.deepseek.com/', runScripts: 'outside-only' });
    const w = dom.window; let sent = false; let done = false;
    w.document.querySelector('form').addEventListener('submit', () => { sent = true; });
    w.chrome = { runtime: { onMessage: { addListener() {} }, async sendMessage(m) {
      if (m.type === 'baton:handoff-pending') return { text: 'line 1\nline 2 <b>&</b>' };
      if (m.type === 'baton:handoff-done') { done = true; return {}; } } } };
    for (const f of ['shared/platforms.js', 'shared/extract.js', 'content/content.js']) w.eval(fs.readFileSync(path.join(EXT, f), 'utf8'));
    await sleep(800);
    assert.strictEqual(w.document.querySelector('textarea').value, 'line 1\nline 2 <b>&</b>');
    assert(done && !sent);
  });
};
