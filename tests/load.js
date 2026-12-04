// Loads extension scripts into a jsdom window for tests.
const fs = require('fs'); const path = require('path');
const { JSDOM } = require('jsdom');
function load(fixture, url) {
  const html = fs.readFileSync(path.join(__dirname, 'fixtures', fixture), 'utf8');
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  dom.window.TextEncoder = TextEncoder; dom.window.TextDecoder = TextDecoder;
  for (const f of ['platforms.js', 'extract.js', 'render.js', 'zip.js'])
    dom.window.eval(fs.readFileSync(path.join(__dirname, '..', 'ext', 'shared', f), 'utf8'));
  const w = dom.window;
  const P = w.BatonPlatforms.detectPlatform(url);
  return { w, P, cap: w.BatonExtract.capture(w.document, P) };
}
module.exports = { load };
