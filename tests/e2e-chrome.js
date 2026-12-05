const { chromium } = require('playwright');
const fs = require('fs'); const path = require('path');
const EXT = '' + require('path').join(__dirname, '..', 'ext') + ''; const FX = '' + require('path').join(__dirname, 'fixtures') + '';
(async () => {
  const ctx = await chromium.launchPersistentContext('/tmp/baton-profile-' + Date.now(), {
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }), headless: false,
    args: ['--headless=new', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-sandbox'],
    viewport: { width: 1280, height: 860 }
  });
  const out = {};
  const sites = { 'chatgpt.com': 'chatgpt.html', 'claude.ai': 'claude.html', 'gemini.google.com': 'gemini.html', 'www.perplexity.ai': 'perplexity.html',
    'chat.deepseek.com': null };
  await ctx.route(/https:\/\/(chatgpt\.com|claude\.ai|gemini\.google\.com|www\.perplexity\.ai|chat\.deepseek\.com)\/.*/, route => {
    const host = new URL(route.request().url()).hostname;
    const f = sites[host];
    const body = f ? fs.readFileSync(path.join(FX, f), 'utf8') : '<html><body><form><textarea id="chat-input"></textarea></form></body></html>';
    route.fulfill({ status: 200, contentType: 'text/html', body });
  });
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const id = sw.url().split('/')[2];
  out.id = id;
  const chat = await ctx.newPage();
  await chat.goto('https://chatgpt.com/c/abc');
  await chat.waitForTimeout(800);

  const patch = `(() => { const q = chrome.tabs.query.bind(chrome.tabs);
     chrome.tabs.query = async (o) => (await q({})).filter(t => (t.url||'').includes('${'%HOST%'}')).slice(0,1); })();`;
  async function popupFor(host, shot) {
    const p = await ctx.newPage();
    await p.setViewportSize({ width: 380, height: 640 });
    const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
    const tabId = await sw.evaluate(async h => { for (const t of await chrome.tabs.query({})) { try { const r = await chrome.tabs.sendMessage(t.id, { type: 'baton:capture' }); if (r.capture.url.includes(h)) return t.id; } catch (e) {} } }, host);
    await p.goto(`chrome-extension://${id}/popup/popup.html?tab=${tabId}`);
    await p.waitForTimeout(1200);
    await p.screenshot({ path: shot, fullPage: true });
    const info = await p.evaluate(() => ({ count: document.getElementById('count').textContent, badge: document.getElementById('badge-name').textContent,
      title: document.getElementById('chat-title').textContent, ready: !document.getElementById('state-ready').hidden,
      err: document.getElementById('error-text').textContent }));
    return { p, info, errs };
  }
  const g = await popupFor('chatgpt.com', '/tmp/baton-e2e-popup-chatgpt.png');
  out.popupChatGPT = g.info; out.popupErrs = g.errs;

  for (const [host, url] of [['claude.ai', 'https://claude.ai/chat/x'], ['gemini.google.com', 'https://gemini.google.com/app/1'], ['perplexity.ai', 'https://www.perplexity.ai/search/x']]) {
    const t = await ctx.newPage(); await t.goto(url); await t.waitForTimeout(600);
    const r = await popupFor(host, `/tmp/baton-e2e-popup-${host.split('.')[0]}.png`);
    out['popup-' + host] = r.info; await r.p.close();
  }

  // Review tab from the ChatGPT popup
  const [review] = await Promise.all([ctx.waitForEvent('page'), g.p.click('#mode-advanced').then(() => g.p.click('#btn-select'))]);
  await review.waitForLoadState(); await review.waitForTimeout(900);
  const rErr = []; review.on('pageerror', e => rErr.push(e.message));
  await review.click('#q-latest'); await review.waitForTimeout(300);
  await review.click('#q-all'); await review.waitForTimeout(300);
  await review.screenshot({ path: '/tmp/baton-e2e-review-preview.png' });
  await review.click('[data-tab="code"]'); await review.waitForTimeout(200);
  await review.screenshot({ path: '/tmp/baton-e2e-review-code.png' });
  await review.click('[data-tab="handoff"]'); await review.waitForTimeout(200);
  await review.screenshot({ path: '/tmp/baton-e2e-review-handoff.png' });
  out.reviewCount = await review.textContent('#sel-count');
  out.reviewErrs = rErr;

  // Downloads from review
  await review.click('#b-partial').catch(() => {});
  const [dl] = await Promise.all([review.waitForEvent('download'), review.click('#x-zip')]);
  const zp = '/tmp/baton-e2e-' + dl.suggestedFilename(); await dl.saveAs(zp); out.zip = zp;
  const [dl2] = await Promise.all([review.waitForEvent('download'), review.click('#x-md')]);
  await dl2.saveAs('/tmp/baton-e2e-' + dl2.suggestedFilename()); out.md = dl2.suggestedFilename();

  // Print preview
  const [pr] = await Promise.all([ctx.waitForEvent('page'), review.click('#x-pdf')]);
  await pr.waitForLoadState(); await pr.waitForTimeout(700);
  await pr.screenshot({ path: '/tmp/baton-e2e-print.png', fullPage: false });
  await pr.pdf({ path: '/tmp/baton-e2e-sample-export.pdf', format: 'A4', printBackground: true }).catch(e => out.pdfErr = e.message);
  // network check: preview must not request anything external
  const reqs = []; const pr2 = await ctx.newPage(); pr2.on('request', r => reqs.push(r.url()));
  await pr2.goto(pr.url()); await pr2.waitForTimeout(600);
  out.previewRequests = reqs.filter(u => !u.startsWith('chrome-extension://'));

  // Handoff: open & paste into DeepSeek (textarea)
  await review.selectOption('#h-target', 'deepseek');
  const [ds] = await Promise.all([ctx.waitForEvent('page'), review.click('#h-go')]);
  await ds.waitForLoadState(); await ds.waitForTimeout(2500);
  out.handoffFilled = (await ds.inputValue('#chat-input')).slice(0, 120);
  console.log(JSON.stringify(out, null, 1));
  await ctx.close();
})().catch(e => { console.error(e); process.exit(1); });
