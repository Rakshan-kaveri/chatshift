// Real Chrome + real extension against a page that only keeps nearby turns on the page
// and loads older turns in batches (like signed-in ChatGPT).
const { chromium } = require('playwright');
const fs = require('fs'); const path = require('path');
const EXT = path.join(__dirname, '..', 'ext');
(async () => {
  const ctx = await chromium.launchPersistentContext('/tmp/bv-' + Date.now(), {
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }), headless: false,
    args: ['--headless=new', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-sandbox'], viewport: { width: 1000, height: 700 } });
  await ctx.route(/https:\/\/chatgpt\.com\/.*/, r => r.fulfill({ status: 200, contentType: 'text/html', body: fs.readFileSync(path.join(__dirname, 'fixtures', 'chatgpt-virtual.html'), 'utf8') }));
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const id = sw.url().split('/')[2];
  const chat = await ctx.newPage(); await chat.goto('https://chatgpt.com/c/virtual'); await chat.waitForTimeout(800);
  const domTurns = await chat.evaluate(() => document.querySelectorAll('[data-accepted-prompt-id]').length);
  const startTop = await chat.evaluate(() => { const s = document.getElementById('scroller'); return s.scrollHeight - s.scrollTop; });
  const tabId = await sw.evaluate(async () => { for (const t of await chrome.tabs.query({})) { try { const r = await chrome.tabs.sendMessage(t.id, { type: 'baton:ping' }); if (r && r.ok) return t.id; } catch (e) {} } });
  const p = await ctx.newPage(); await p.setViewportSize({ width: 380, height: 600 });
  const progress = [];
  p.on('console', () => {});
  const t0 = Date.now();
  await p.goto(`chrome-extension://${id}/popup/popup.html?tab=${tabId}`);
  await chat.bringToFront();   // a real popup sits over the chat, which stays the active tab
  await p.waitForTimeout(400);
  progress.push(await p.textContent('#load-text'));
  await p.screenshot({ path: '/tmp/shot-reading.png' });
  await p.waitForSelector('#state-ready:not([hidden])', { timeout: 120000 });
  const seconds = ((Date.now() - t0) / 1000).toFixed(1);
  const count = await p.textContent('#count');
  const codeFact = await p.textContent('#code-fact');
  const backAt = await chat.evaluate(() => { const s = document.getElementById('scroller'); return s.scrollHeight - s.scrollTop; });
  // Second open: should come from the cache, instantly.
  const t1 = Date.now();
  await p.goto(`chrome-extension://${id}/popup/popup.html?tab=${tabId}`);
  await p.waitForSelector('#state-ready:not([hidden])', { timeout: 30000 });
  const reopenSeconds = ((Date.now() - t1) / 1000).toFixed(1);
  // Export what it read and check every question made it in order
  const order = await sw.evaluate(async tabId => {
    const r = await chrome.tabs.sendMessage(tabId, { type: 'baton:capture' });
    return r.capture.messages.map(m => m.role[0] + (JSON.stringify(m.blocks).match(/number (\d+)/) || [])[1]).join(',');
  }, tabId);
  const expected = Array.from({ length: 40 }, (_, i) => `u${i + 1},a${i + 1}`).join(',');
  console.log(JSON.stringify({ domTurnsVisible: domTurns, count, codeFact, seconds, reopenSeconds, firstProgress: progress[0],
    orderCorrect: order === expected, placeKept: Math.abs(backAt - startTop) < 5 }, null, 1));
  await ctx.close();
})().catch(e => { console.error(e); process.exit(1); });
