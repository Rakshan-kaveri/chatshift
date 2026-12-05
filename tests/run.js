const assert = require('assert');
const fs = require('fs'); const path = require('path'); const { execFileSync } = require('child_process');
const { JSDOM } = require('jsdom');
const { load } = require('./load');
const results = [];
function test(name, fn) {
  try { fn(); results.push([name, 'PASS', '']); }
  catch (e) { results.push([name, 'FAIL', e.message.split('\n')[0]]); }
}
const NOW = new Date('2026-12-04T12:00:00Z');
const plain = x => JSON.parse(JSON.stringify(x));

/* ---------- extraction on each platform sample ---------- */
const samples = [
  ['chatgpt.html', 'https://chatgpt.com/c/abc', 'ChatGPT', 4],
  ['claude.html', 'https://claude.ai/chat/x', 'Claude', 4],
  ['gemini.html', 'https://gemini.google.com/app/1', 'Gemini', 2],
  ['perplexity.html', 'https://www.perplexity.ai/search/x', 'Perplexity', 4],
];
for (const [fx, url, name, n] of samples) {
  test(`${name}: captures ${n} turns in order with roles`, () => {
    const { cap, P } = load(fx, url);
    assert.strictEqual(P.name, name);
    assert.strictEqual(cap.messages.length, n);
    cap.messages.forEach((m, i) => assert.strictEqual(m.role, i % 2 ? 'assistant' : 'user'));
  });
}

test('ChatGPT live layout (Dec 2026, li[data-message-role]): all turns, content, code, streaming, title', () => {
  const { w, cap } = load('chatgpt-2026.html', 'https://chatgpt.com/uc/6b12');
  const R = w.BatonRender;
  assert.deepStrictEqual(plain(cap.messages.map(m => m.role)), ['user', 'assistant', 'user', 'assistant']);
  assert.strictEqual(cap.streaming, true, 'last answer lacks data-message-complete');
  assert.strictEqual(cap.title, 'Write hello world in C as a code block.');
  const md = R.toMarkdown(R.prepare(cap, {}), {});
  assert(md.includes('```c\n#include <stdio.h>\n\nint main() {'), 'code block');
  assert(!/\nc\n/.test(md) && !md.includes('Copy response') && !md.includes('Old chat'));
  assert(md.includes('### Hello World'));
  assert.strictEqual(plain(R.codeFiles(R.prepare(cap, {}).messages).map(f => f.name))[0], 'snippet-01.c');
});

test('Perplexity live layout (Dec 2026): turns, timestamp stripped, data-attribute citations numbered', () => {
  const { w, cap } = load('perplexity-2026.html', 'https://www.perplexity.ai/session/x');
  const R = w.BatonRender;
  assert.deepStrictEqual(plain(cap.messages.map(m => m.role)), ['user', 'assistant', 'user', 'assistant']);
  const doc = R.prepare(cap, {});
  const md = R.toMarkdown(doc, {});
  assert(!md.includes('11:26 PM'), 'timestamp leaked into prompt');
  assert.deepStrictEqual(plain(doc.sources.map(s => s.href)), ['https://immi.homeaffairs.gov.au/x', 'https://www.britannica.com/place/Canberra']);
  assert((md.match(/\[\[1\]\]/g) || []).length === 2, 'repeat citation should reuse [1]');
  assert(!md.includes('+1') && !md.includes('+3'));
});

test('ChatGPT signed-in layout: hidden "You said:" headings are not counted as messages', () => {
  const { JSDOM } = require('jsdom');
  const turn = (i) => `<div data-content-search-turn-key="t${i}"><h4 class="sr-only m-0" data-conversation-role="user">You said:You</h4>
    <div data-accepted-prompt-id="p${i}"><div data-user-message-bubble="true"><div>question ${i}</div></div></div>
    <h4 class="sr-only m-0" data-conversation-role="assistant" tabindex="-1">ChatGPT said:ChatGPT</h4>
    <div data-chatgpt-assistant-response="" data-chatgpt-search-message-ids="r${i}"><div data-response-body="r${i}"><p>answer ${i}</p><button>Copy</button></div></div></div>`;
  const d = new JSDOM('<main>' + turn(1) + turn(2) + '</main>', { url: 'https://chatgpt.com/c/x', runScripts: 'outside-only' });
  d.window.eval(fs.readFileSync('ext/shared/platforms.js', 'utf8')); d.window.eval(fs.readFileSync('ext/shared/extract.js', 'utf8'));
  const cap = d.window.BatonExtract.capture(d.window.document, d.window.BatonPlatforms.detectPlatform('https://chatgpt.com/c/x'));
  assert.deepStrictEqual(plain(cap.messages.map(m => m.role + ':' + m.id)), ['user:u:p1', 'assistant:a:r1', 'user:u:p2', 'assistant:a:r2']);
});

test('Generic role-attribute scan finds turns on an unknown layout', () => {
  const { JSDOM } = require('jsdom');
  const d = new JSDOM('<div data-turn-role="user"><p>q1</p></div><div data-turn-role="assistant"><p>a1</p></div><div data-sender="human">q2</div><div data-sender="ai"><p>a2</p></div>', { url: 'https://chat.qwen.ai/c/1', runScripts: 'outside-only' });
  d.window.eval(fs.readFileSync('ext/shared/platforms.js', 'utf8')); d.window.eval(fs.readFileSync('ext/shared/extract.js', 'utf8'));
  const cap = d.window.BatonExtract.capture(d.window.document, d.window.BatonPlatforms.detectPlatform('https://chat.qwen.ai/c/1'));
  assert.deepStrictEqual(plain(cap.messages.map(m => m.role)), ['user', 'assistant', 'user', 'assistant']);
});

test('ChatGPT: UI noise (Copy, thumbs, line numbers, language badge) stripped', () => {
  const { w, cap } = load('chatgpt.html', 'https://chatgpt.com/c/abc');
  const md = w.BatonRender.toMarkdown(w.BatonRender.prepare(cap, { now: NOW }), {});
  assert(!/Copy code|👍/.test(md), 'noise leaked');
  assert(md.includes('```c\n#include <stdio.h>\nint main'), 'line numbers leaked');
  assert(!/\njava\n/.test(md), 'language badge leaked');
});

test('Streaming answer is detected', () => {
  assert.strictEqual(load('chatgpt.html', 'https://chatgpt.com/c/abc').cap.streaming, true);
  assert.strictEqual(load('claude.html', 'https://claude.ai/chat/x').cap.streaming, false);
});

/* ---------- acceptance: code files ---------- */
let zipPath;
test('One reply with Java, Python and C produces three separate files', () => {
  const { w, cap } = load('chatgpt.html', 'https://chatgpt.com/c/abc');
  const R = w.BatonRender;
  const doc = R.prepare(cap, { selectedIds: ['a:a1'], now: NOW });
  const files = R.codeFiles(doc.messages);
  assert.deepStrictEqual(plain(files.map(f => f.name)), ['HelloWorld.java', 'snippet-01.py', 'snippet-02.c']);
  const zip = w.BatonZip.makeZip(files.map(f => ({ name: f.name, data: f.text })), NOW);
  zipPath = '/tmp/baton-code-test.zip';
  fs.writeFileSync(zipPath, Buffer.from(zip));
  const out = JSON.parse(execFileSync('python3', ['-c', `
import zipfile, json, sys
z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
print(json.dumps({n: z.read(n).decode('utf-8') for n in z.namelist()}))`, zipPath]).toString());
  files.forEach(f => assert.strictEqual(out[f.name], f.text, 'mismatch in ' + f.name));
  assert(out['snippet-01.py'].includes('\n\n# keep blank line above') && out['snippet-01.py'].includes('\tprint("tab indented")'));
  assert(out['HelloWorld.java'].includes('System.out.println("Hello <World> & friends");'));
});

test('Filenames: explicit name comment wins, duplicates resolved, unknown language → .txt', () => {
  const { w, cap } = load('claude.html', 'https://claude.ai/chat/x');
  const R = w.BatonRender;
  const names = R.codeFiles(R.prepare(cap, {}).messages).map(f => f.name);
  assert.deepStrictEqual(plain(names), ['snippet-01.cpp', 'sorter.py', 'snippet-02.py', 'snippet-03.txt']);
  const d = R.dedupeNames([{ name: 'a.py' }, { name: 'a.py' }, { name: 'A.py' }, { name: '../evil:name?.py' }]).map(f => f.name);
  assert.deepStrictEqual(plain(d), ['a.py', 'a-2.py', 'A-3.py', 'evil-name-.py']);
});

/* ---------- acceptance: selection + sources ---------- */
test('Selecting one answer exports only that answer and its cited sources (MD, PDF HTML, clipboard)', () => {
  const { w, cap } = load('chatgpt.html', 'https://chatgpt.com/c/abc');
  const R = w.BatonRender;
  const doc = R.prepare(cap, { selectedIds: ['a:a2'], now: NOW });
  const md = R.toMarkdown(doc, {});
  const html = R.toHTML(doc, {});
  const notion = R.toNotion(doc, {});
  for (const out of [md, html, notion.text, notion.html]) {
    assert(!out.includes('three'), 'other answer leaked');
    assert(!out.includes('Write hello world'), 'user prompt leaked');
    assert(!out.includes('docs.python.org'), 'source from unselected message leaked');
    assert(out.includes('en.wikipedia.org/wiki/Java'), 'cited source missing');
  }
  assert.strictEqual(doc.sources.length, 2);
  assert(md.includes('1. [en.wikipedia.org](<https://en.wikipedia.org/wiki/Java#History>)'));
  assert(md.includes('2. \\[3\\] (no link shown on the page)'));
});

test('Repeated citations to the same URL share one number; numbering restarts for the selection', () => {
  const { w, cap } = load('perplexity.html', 'https://www.perplexity.ai/search/x');
  const R = w.BatonRender;
  const all = R.prepare(cap, {});
  assert.deepStrictEqual(plain(all.sources.map(s => s.href)), ['https://example.com/review', 'https://lenovo.example/tp', 'https://cb.example/x']);
  const md = R.toMarkdown(all, {});
  assert((md.match(/\[\[1\]\]/g) || []).length === 2);
  const last = R.prepare(cap, { selectedIds: [cap.messages[3].id] });
  assert.deepStrictEqual(plain(last.sources.map(s => [s.n, s.href])), [[1, 'https://cb.example/x']]);
});

/* ---------- acceptance: hostile code ---------- */
test('Code with <script>, & and triple backticks survives export character-for-character', () => {
  const { w, cap } = load('chatgpt.html', 'https://chatgpt.com/c/abc');
  const R = w.BatonRender;
  const doc = R.prepare(cap, { selectedIds: ['a:a2'], now: NOW });
  const original = '<script>alert("x & y")</script>\n```js\nconsole.log(\'fence inside\')\n```\n&amp; stays literal';
  const code = doc.messages[0].blocks.find(b => b.t === 'code');
  assert.strictEqual(code.text, original);
  const md = R.toMarkdown(doc, {});
  assert(md.includes('````html\n' + original + '\n````'), 'markdown fence not lengthened');
  assert.strictEqual(R.codeFiles(doc.messages)[0].text, original);
});

test('Preview renders hostile code as inert text (no script element, exact text)', () => {
  const { w, cap } = load('chatgpt.html', 'https://chatgpt.com/c/abc');
  const R = w.BatonRender;
  const doc = R.prepare(cap, { now: NOW });
  const page = new JSDOM('<main id="p"></main>');
  const el = page.window.document.getElementById('p');
  el.innerHTML = R.toHTML(doc, {});
  assert.strictEqual(el.querySelectorAll('script, iframe, img, object').length, 0);
  const codes = Array.from(el.querySelectorAll('figure.code code')).map(c => c.textContent);
  assert(codes.includes('<script>alert("x & y")</script>\n```js\nconsole.log(\'fence inside\')\n```\n&amp; stays literal'));
  el.querySelectorAll('a').forEach(a => assert(/^https?:/.test(a.getAttribute('href'))));
});

/* ---------- redaction ---------- */
test('Redaction replaces values inside exported text (MD, HTML, handoff)', () => {
  const { w, cap } = load('chatgpt.html', 'https://chatgpt.com/c/abc');
  const R = w.BatonRender;
  const doc = R.prepare(cap, { redactions: [R.PRESET_REDACTIONS.emails, { find: 'Rakshan', replace: '[name]' }], hideUrl: true });
  const md = R.toMarkdown(doc, {}); const html = R.toHTML(doc, {});
  const hp = R.handoffPrompt(doc, { mode: 'full' }).text;
  for (const out of [md, html, hp]) { assert(!/rakshan@example\.com/i.test(out)); assert(!out.includes('chatgpt.com/c/abc')); }
  assert(md.includes('[email]'));
});

/* ---------- handoff ---------- */
test('Handoff prompt: compact keeps every prompt, latest answer and latest code; estimates tokens', () => {
  const { w, cap } = load('claude.html', 'https://claude.ai/chat/x');
  const R = w.BatonRender;
  const res = R.handoffPrompt(R.prepare(cap, {}), { mode: 'compact' });
  assert(res.text.includes('Sort a list in C++') && res.text.includes('And in Python, save it as sorter.py'));
  assert(res.text.includes('print(sorted([3, 1, 2]))'));
  assert(res.text.includes('std::sort(v.begin(), v.end())'), 'older code lost');
  assert(res.text.includes('=== WHERE WE LEFT OFF ==='));
  assert(res.tokens > 50 && res.tokens < 2000);
  const recent = R.handoffPrompt(R.prepare(cap, {}), { mode: 'recent', lastTurns: 1 }).text;
  assert(!recent.includes('Sort a list in C++'));
});

test('Simple mode picks the most context that fits: full → shortened → recent turns', () => {
  const { w, cap } = load('claude.html', 'https://claude.ai/chat/x');
  const R = w.BatonRender;
  const doc = R.prepare(cap, {});
  assert.strictEqual(R.smartHandoff(doc, { budget: 24000 }).mode, 'full');
  const big = JSON.parse(JSON.stringify(cap));
  const filler = 'word '.repeat(3000);
  for (let i = 0; i < 12; i++) big.messages.push({ id: 'u' + i, role: 'user', blocks: [{ t: 'plain', v: 'question ' + i }] },
    { id: 'a' + i, role: 'assistant', blocks: [{ t: 'p', c: [{ t: 'text', v: filler }] }] });
  const bd = R.prepare(big, {});
  const c = R.smartHandoff(bd, { budget: 24000 });
  assert.strictEqual(c.mode, 'compact'); assert(c.tokens <= 24000);
  assert(c.text.includes('Sort a list in C++') && c.text.includes('question 11'), 'compact must keep every prompt');
  const r = R.smartHandoff(bd, { budget: 4500 });
  assert.strictEqual(r.mode, 'recent'); assert(r.tokens <= 4500 && r.turns >= 1);
  assert(r.text.includes('question 11'));
});

/* ---------- formatting ---------- */
test('Markdown keeps lists, nested lists, tables, quotes, math, links', () => {
  const R0 = load('chatgpt.html', 'https://chatgpt.com/c/abc');
  const md = R0.w.BatonRender.toMarkdown(R0.w.BatonRender.prepare(R0.cap, {}), {});
  assert(md.includes('- Python is *dynamic*\n  - nested item'));
  assert(md.includes('| Java | static \\| strong |'));
  assert(md.includes('$E=mc^2$'));
  const c = load('claude.html', 'https://claude.ai/chat/x');
  const cmd = c.w.BatonRender.toMarkdown(c.w.BatonRender.prepare(c.cap, {}), {});
  assert(cmd.includes('> Average complexity is O(n log n).') && cmd.includes('3. Third\n4. Fourth'));
  const g = load('gemini.html', 'https://gemini.google.com/app/1');
  const gmd = g.w.BatonRender.toMarkdown(g.w.BatonRender.prepare(g.cap, {}), {});
  assert(gmd.includes('$$\n\\int x\\,dx = \\frac{x^2}{2}+C\n$$') && gmd.includes('日本語も') && gmd.includes('```python\nimport sympy'));
});

test('Full ZIP bundle contains md, html, sources, code files and handoff prompt', () => {
  const { w, cap } = load('chatgpt.html', 'https://chatgpt.com/c/abc');
  const R = w.BatonRender;
  const files = R.bundleFiles(R.prepare(cap, { now: NOW }), {}, { css: 'body{}' });
  const names = files.map(f => f.name.split('/').slice(1).join('/'));
  assert.deepStrictEqual(plain(names), ['conversation.md', 'conversation.html', 'sources.md', 'code/HelloWorld.java', 'code/snippet-01.py', 'code/snippet-02.c', 'code/snippet-03.html', 'handoff-prompt.txt']);
  const html = files[1].data;
  assert(html.includes("default-src 'none'") && !/<script/i.test(html.replace(/&lt;script/g, '')));
});

test('Unsupported site detected; empty page yields zero messages (no empty "success")', () => {
  const { w } = load('chatgpt.html', 'https://chatgpt.com/c/abc');
  assert.strictEqual(w.BatonPlatforms.detectPlatform('https://example.com/'), null);
  ['https://chat.deepseek.com/a', 'https://grok.com/c/1', 'https://copilot.microsoft.com/', 'https://chat.mistral.ai/chat/1', 'https://chat.qwen.ai/c/1', 'https://www.meta.ai/c/1', 'https://chat.openai.com/c/1']
    .forEach(u => assert(w.BatonPlatforms.detectPlatform(u), u));
  const empty = new JSDOM('<p>hi</p>', { url: 'https://chatgpt.com/', runScripts: 'outside-only' });
  empty.window.eval(fs.readFileSync('ext/shared/platforms.js', 'utf8')); empty.window.eval(fs.readFileSync('ext/shared/extract.js', 'utf8'));
  assert.strictEqual(empty.window.BatonExtract.capture(empty.window.document, empty.window.BatonPlatforms.detectPlatform('https://chatgpt.com/')).messages.length, 0);
});

module.exports = { results, test };
if (require.main === module) {
  require('./ui-smoke')(test).then(() => {
    const w = Math.max(...results.map(r => r[0].length));
    results.forEach(([n, s, e]) => console.log((s === 'PASS' ? '✔ ' : '✘ ') + n.padEnd(w) + (e ? '  → ' + e : '')));
    const fails = results.filter(r => r[1] !== 'PASS').length;
    console.log(`\n${results.length - fails}/${results.length} passed`);
    fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(results, null, 1));
    process.exit(fails ? 1 : 0);
  });
}
