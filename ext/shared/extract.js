/*
 * ChatShift — DOM capture engine.
 * Turns the visible conversation into a small, safe block tree (no HTML is
 * kept). Every exporter, the preview and the handoff prompt render from this
 * same tree, so what you preview is exactly what you export.
 *
 * Block nodes:  p{c} h{level,c} list{ordered,start,items:[blocks[]]} quote{b}
 *               code{lang,text,label} table{rows:[[inl[]]],head} hr plain{v}
 *               math{v} img{alt}
 * Inline nodes: text{v} b{c} i{c} s{c} code{v} a{href,c} cite{href,label,title}
 *               br math{v} img{alt}
 */
(function (root) {
  'use strict';

  const BLOCK_TAGS = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'ASIDE', 'HEADER', 'FOOTER', 'NAV',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'PRE', 'BLOCKQUOTE', 'TABLE', 'HR', 'FIGURE',
    'FIGCAPTION', 'DETAILS', 'SUMMARY', 'DL', 'DT', 'DD', 'FORM', 'FIELDSET']);

  const SKIP_TAGS = new Set(['BUTTON', 'SVG', 'svg', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'INPUT',
    'TEXTAREA', 'SELECT', 'OPTION', 'IFRAME', 'CANVAS', 'VIDEO', 'AUDIO', 'PATH', 'path', 'LINK', 'META']);

  /* UI chrome that never belongs in an export. */
  const NOISE = [
    'button', '[role="button"]:not(a)', '[role="tooltip"]', '[role="menu"]', '[role="toolbar"]',
    '[data-testid*="copy" i]', '[data-testid*="feedback" i]', '[data-testid*="thumb" i]',
    '[data-testid*="regenerate" i]', '[data-testid*="model-switcher" i]', '[aria-label*="Copy" i]:not(a)',
    '.sr-only', '.visually-hidden', '[class*="tooltip" i]', '[class*="popover" i]',
    '[class*="line-number" i]', '[class*="linenumber" i]', '.react-syntax-highlighter-line-number',
    '.hljs-ln-numbers', '.code-block-decoration', '[class*="copy-button" i]', 'mat-icon', 'source-footnote'
  ].join(',');

  const LINE_NUMBER = /line-?number|linenumber|hljs-ln-n|gutter/i;
  const CITATION_HINT = /citation|footnote|source-?ref|reference|cite/i;
  const FILENAME_RE = /^[\w][\w.\-]*\.[A-Za-z0-9]{1,10}$/;

  function q(rootEl, sels) {
    for (const s of sels || []) {
      try { const el = rootEl.querySelector(s); if (el) return el; } catch (e) { /* bad selector on old engine */ }
    }
    return null;
  }
  function qa(rootEl, sel) {
    try { return Array.from(rootEl.querySelectorAll(sel)); } catch (e) { return []; }
  }

  function safeHref(href) {
    if (!href) return null;
    const h = String(href).trim();
    return /^(https?:|mailto:)/i.test(h) ? h : null;
  }

  function cls(el) {
    const c = el.getAttribute && el.getAttribute('class');
    return c ? String(c) : '';
  }

  /* ---------------- code blocks ---------------- */

  function codeText(el) {
    // CodeMirror-style editors keep one element per line.
    const lines = qa(el, '.cm-line');
    if (lines.length) return lines.map(l => rawText(l)).join('\n');
    return rawText(el);
  }

  function rawText(node) {
    let out = '';
    (function walk(n) {
      if (n.nodeType === 3) { out += n.nodeValue; return; }
      if (n.nodeType !== 1) return;
      const tag = n.tagName;
      if (tag === 'BR') { out += '\n'; return; }
      if (tag === 'BUTTON' || tag === 'svg' || tag === 'SVG' || tag === 'STYLE' || tag === 'SCRIPT') return;
      if (LINE_NUMBER.test(cls(n)) || n.hasAttribute('data-line-number')) return;
      const startLen = out.length;
      for (const c of n.childNodes) walk(c);
      // Block elements used as "lines" inside a code element need a newline after them.
      if ((tag === 'DIV' || tag === 'P') && out.length > startLen && !out.endsWith('\n') && n.nextSibling) out += '\n';
    })(node);
    return out;
  }

  function langFromCls(el) {
    if (!el) return '';
    const m = cls(el).match(/(?:^|\s)(?:language|lang)-([\w#+.\-]+)/i);
    return m ? m[1] : (el.getAttribute('data-code-language') || el.getAttribute('data-language') || el.getAttribute('data-lang') || '');
  }

  /*
   * Read the language badge / filename header that sites draw around a <pre>,
   * store it on the <pre>, and remove the header so it never leaks into the
   * export as stray text. Runs before noise stripping.
   */
  function annotateCode(rootEl) {
    for (const pre of qa(rootEl, 'pre')) {
      const codeEl = pre.querySelector('code') || q(pre, ['.cm-content']) || pre;
      let lang = langFromCls(codeEl) || langFromCls(pre);
      let label = '';
      const headers = [];
      const consider = el => {
        if (!el || el === pre || el.contains(pre) || (codeEl !== pre && el.contains(codeEl))) return;
        if (/^(P|H[1-6]|LI|UL|OL|TABLE|BLOCKQUOTE|PRE)$/.test(el.tagName)) return;
        const tmp = el.cloneNode(true);
        qa(tmp, 'button, svg, [role="button"], mat-icon').forEach(x => x.remove());
        const word = (tmp.textContent || '').replace(/\s+/g, ' ')
          .replace(/\b(copy code|copy|copied!?|edit|run|download|preview|collapse|expand)\b/gi, '').trim();
        if (!word || word.length > 60) return;
        if (FILENAME_RE.test(word)) { if (!label) label = word; headers.push(el); }
        else if (/^[A-Za-z][\w#+.\-]{0,20}$/.test(word)) { if (!lang) lang = word; headers.push(el); }
      };
      // headers inside the <pre> (ChatGPT) …
      for (const c of Array.from(pre.children)) consider(c);
      // … and in a wrapper around it (Claude, Gemini, DeepSeek), never at message root level.
      let wrap = pre.parentElement;
      for (let depth = 0; wrap && wrap !== rootEl && depth < 3; depth++, wrap = wrap.parentElement) {
        const kids = Array.from(wrap.children);
        if (kids.length > 4) break;
        kids.forEach(k => { if (!k.contains(pre)) { consider(k); qa(k, '*').forEach(consider); } });
      }
      pre.setAttribute('data-baton-lang', (lang || '').toLowerCase());
      if (label) pre.setAttribute('data-baton-label', label);
      headers.forEach(h => { if (h.parentNode && !h.contains(pre)) h.parentNode.removeChild(h); });
    }
  }

  function codeBlock(pre) {
    const codeEl = pre.querySelector('code') || q(pre, ['.cm-content']) || pre;
    const lang = pre.getAttribute('data-baton-lang') || langFromCls(codeEl).toLowerCase();
    const label = pre.getAttribute('data-baton-label') || '';
    let text = codeText(codeEl);
    text = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
    return { t: 'code', lang, text, label };
  }

  /* ---------------- math ---------------- */

  function mathOf(el) {
    const dm = el.getAttribute && el.getAttribute('data-math');
    if (dm) return dm;
    const ann = el.querySelector && el.querySelector('annotation[encoding="application/x-tex"]');
    if (ann) return ann.textContent.trim();
    return null;
  }
  function isMath(el) {
    const c = cls(el);
    return /(^|\s)(katex|katex-display|math-inline|math-block|MathJax)(\s|$)/.test(c) || (el.hasAttribute && el.hasAttribute('data-math'));
  }

  /* ---------------- citations ---------------- */

  function isCitation(a, ctx) {
    if (ctx.citationSel && ctx.citationSel.some(s => { try { return a.closest(s); } catch (e) { return false; } })) return true;
    let n = a;
    for (let i = 0; i < 3 && n && n !== ctx.root; i++, n = n.parentElement) {
      if (CITATION_HINT.test(cls(n)) || CITATION_HINT.test(n.getAttribute('data-testid') || '')) return true;
      if (n.tagName === 'SUP') return true;
    }
    const t = (a.textContent || '').trim();
    return /^\[?\d{1,3}\]?$/.test(t);
  }

  /* Citation chips that keep their URL in a data attribute (e.g. Perplexity's data-pplx-citation-url). */
  function citationFromAttrs(el) {
    if (!el.attributes || el.tagName === 'A') return null;
    let isCite = false, href = null;
    for (const a of el.attributes) {
      if (/^data-[\w-]*citation/i.test(a.name)) isCite = true;
      if (/^data-[\w-]*(citation-url|source-url|cite-url)$/i.test(a.name) && /^https?:/i.test(a.value)) href = a.value;
    }
    if (!isCite) return null;
    if (!href) { const inner = el.querySelector('a[href^="http"]'); if (inner) href = inner.getAttribute('href'); }
    const label = (el.textContent || '').replace(/\s+/g, ' ').replace(/\s*\+\d+\s*$/, '').trim();
    return { t: 'cite', href: safeHref(href), label: label || 'source', title: '' };
  }

  function citeNode(el, href) {
    const label = (el.textContent || '').replace(/\s+/g, ' ').trim();
    const title = (el.getAttribute('title') || el.getAttribute('aria-label') || '').trim();
    return { t: 'cite', href: safeHref(href), label: label || title || 'source', title };
  }

  /* ---------------- inline / block walkers ---------------- */

  function inlines(node, ctx) {
    const out = [];
    for (const n of node.childNodes) pushInline(out, n, ctx);
    return out;
  }

  function pushInline(out, n, ctx) {
    if (n.nodeType === 3) {
      const v = n.nodeValue.replace(/[\t\n\r ]+/g, ' ');
      if (v) out.push({ t: 'text', v });
      return;
    }
    if (n.nodeType !== 1) return;
    const tag = n.tagName;
    if (SKIP_TAGS.has(tag)) return;
    if (isMath(n)) { const m = mathOf(n); if (m) { out.push({ t: 'math', v: m }); return; } }
    if (n.getAttribute('aria-hidden') === 'true' && !n.querySelector('a[href]')) return;
    const attrCite = citationFromAttrs(n);
    if (attrCite) { out.push(attrCite); return; }
    switch (tag) {
      case 'BR': out.push({ t: 'br' }); return;
      case 'STRONG': case 'B': out.push({ t: 'b', c: inlines(n, ctx) }); return;
      case 'EM': case 'I': out.push({ t: 'i', c: inlines(n, ctx) }); return;
      case 'DEL': case 'S': case 'STRIKE': out.push({ t: 's', c: inlines(n, ctx) }); return;
      case 'CODE': out.push({ t: 'code', v: rawText(n) }); return;
      case 'IMG': out.push({ t: 'img', alt: (n.getAttribute('alt') || 'image').trim() }); return;
      case 'A': {
        const href = n.getAttribute('href');
        if (isCitation(n, ctx)) { out.push(citeNode(n, href)); return; }
        const c = inlines(n, ctx);
        const sh = safeHref(href);
        if (sh) out.push({ t: 'a', href: sh, c: c.length ? c : [{ t: 'text', v: sh }] });
        else out.push(...c);
        return;
      }
      default: {
        // A citation label shown without a link (e.g. "[3]" chip with no URL exposed).
        if (CITATION_HINT.test(cls(n)) && !n.querySelector('a[href]')) {
          const t = (n.textContent || '').trim();
          if (t && t.length <= 40) { out.push({ t: 'cite', href: null, label: t, title: '' }); return; }
        }
        if (BLOCK_TAGS.has(tag)) { // block inside inline context: flatten with spaces
          const inner = inlines(n, ctx);
          if (inner.length) { out.push({ t: 'text', v: ' ' }, ...inner, { t: 'text', v: ' ' }); }
          return;
        }
        out.push(...inlines(n, ctx));
      }
    }
  }

  function trimInl(arr) {
    const a = arr.slice();
    while (a.length && a[0].t === 'text' && !a[0].v.trim()) a.shift();
    while (a.length && ((a[a.length - 1].t === 'text' && !a[a.length - 1].v.trim()) || a[a.length - 1].t === 'br')) a.pop();
    if (a.length && a[0].t === 'text') a[0] = { t: 'text', v: a[0].v.replace(/^\s+/, '') };
    const L = a.length - 1;
    if (L >= 0 && a[L].t === 'text') a[L] = { t: 'text', v: a[L].v.replace(/\s+$/, '') };
    return a;
  }

  function blocks(node, ctx) {
    const out = [];
    let para = [];
    const flush = () => {
      const t = trimInl(para);
      if (t.length) out.push({ t: 'p', c: t });
      para = [];
    };
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { pushInline(para, n, ctx); continue; }
      if (n.nodeType !== 1) continue;
      const tag = n.tagName;
      if (SKIP_TAGS.has(tag)) continue;
      if (isMath(n)) {
        const m = mathOf(n);
        if (m) {
          const display = /katex-display|math-block/.test(cls(n)) || tag === 'DIV';
          if (display) { flush(); out.push({ t: 'math', v: m }); } else para.push({ t: 'math', v: m });
          continue;
        }
      }
      if (tag === 'PRE') { flush(); out.push(codeBlock(n)); continue; }
      // Some sites wrap the <pre> in custom elements / divs with a header bar.
      if (!BLOCK_TAGS.has(tag) && n.querySelector && n.querySelector('pre') && !isInlineWrapper(n)) {
        flush(); out.push(...blocks(n, ctx)); continue;
      }
      if (!BLOCK_TAGS.has(tag)) { pushInline(para, n, ctx); continue; }
      flush();
      switch (tag) {
        case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6': {
          const c = trimInl(inlines(n, ctx));
          if (c.length) out.push({ t: 'h', level: +tag[1], c });
          break;
        }
        case 'UL': case 'OL': {
          const items = Array.from(n.children).filter(li => li.tagName === 'LI').map(li => blocks(li, ctx));
          if (items.length) out.push({ t: 'list', ordered: tag === 'OL', start: +(n.getAttribute('start') || 1), items });
          break;
        }
        case 'BLOCKQUOTE': { const b = blocks(n, ctx); if (b.length) out.push({ t: 'quote', b }); break; }
        case 'HR': out.push({ t: 'hr' }); break;
        case 'TABLE': { const tb = table(n, ctx); if (tb) out.push(tb); break; }
        default: out.push(...blocks(n, ctx));
      }
    }
    flush();
    return out;
  }

  function isInlineWrapper(n) { return n.tagName === 'A' || n.tagName === 'CODE'; }

  function table(el, ctx) {
    const rows = [];
    let head = false;
    qa(el, 'tr').forEach((tr, idx) => {
      const cells = Array.from(tr.children).filter(c => c.tagName === 'TD' || c.tagName === 'TH');
      if (!cells.length) return;
      if (idx === 0 && cells.every(c => c.tagName === 'TH')) head = true;
      rows.push(cells.map(c => trimInl(inlines(c, ctx))));
    });
    return rows.length ? { t: 'table', rows, head } : null;
  }

  /* ---------------- conversation capture ---------------- */

  /** Every element matched by any selector in the list (all fallbacks count, not just the first hit). */
  function collect(doc, sels) {
    const seen = new Set();
    const els = [];
    for (const s of sels || []) for (const el of qa(doc, s)) if (!seen.has(el)) { seen.add(el); els.push(el); }
    return els;
  }

  const ROLE_ATTR = /^data-[\w-]*(role|author|sender|speaker)$/i;
  const USER_VAL = /^(user|human|me|you|prompt|query|question)$/i;
  const ASST_VAL = /^(assistant|ai|bot|model|chatbot|response|answer|agent|gpt|claude|gemini)$/i;

  /** Site-agnostic pass: any element that labels itself as a user or assistant turn. */
  function scanRoleAttrs(doc) {
    const out = { user: [], assistant: [] };
    const all = doc.body ? doc.body.getElementsByTagName('*') : [];
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (!el.hasAttributes()) continue;
      for (const a of el.attributes) {
        if (!ROLE_ATTR.test(a.name)) continue;
        const v = a.value.trim();
        if (USER_VAL.test(v)) out.user.push(el);
        else if (ASST_VAL.test(v)) out.assistant.push(el);
        break;
      }
    }
    return out;
  }

  function plainBlocks(el) {
    const clone = el.cloneNode(true);
    qa(clone, NOISE).forEach(x => x.remove());
    let txt = rawText(clone).replace(/\r\n?/g, '\n').replace(/ /g, ' ');
    txt = txt.replace(/^\s*\n/, '').replace(/\s+$/, '');
    return txt ? [{ t: 'plain', v: txt }] : [];
  }

  function richBlocks(el, platform) {
    const clone = el.cloneNode(true);
    annotateCode(clone);
    qa(clone, NOISE).forEach(x => {
      // never remove a pre's text when a noise selector matched its wrapper header
      if (!x.querySelector || !x.querySelector('pre')) x.remove();
    });
    return blocks(clone, { root: clone, citationSel: platform && platform.citation });
  }

  /* Attributes sites use for a message's own id. Stable ids let a scroll sweep merge
     the same turn seen twice instead of counting it again. */
  const ID_ATTRS = ['data-message-id', 'data-accepted-prompt-id', 'data-response-body', 'data-chatgpt-search-message-ids',
    'data-chatgpt-selection-message-id', 'data-content-search-unit-key', 'data-turn-id', 'data-msg-id'];

  function msgId(el, role, blocks) {
    for (const a of ID_ATTRS) {
      const v = el.getAttribute(a) || (el.querySelector('[' + a + ']') || { getAttribute: () => null }).getAttribute(a);
      if (v) return role[0] + ':' + v.split(/[\s,]/)[0];
    }
    if (el.id && /\d/.test(el.id)) return role[0] + ':' + el.id;
    // No id on the page: fall back to a hash of the content.
    const str = role + JSON.stringify(blocks).slice(0, 4000);
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return role[0] + ':h' + (h >>> 0).toString(36);
  }

  function capture(doc, platform, opts) {
    opts = opts || {};
    const P = platform || {};
    const G = (root.BatonPlatforms && root.BatonPlatforms.GENERIC) || { user: [], assistant: [] };
    const items = messageItems(doc, P, G);
    return buildCapture(doc, P, items, opts);
  }

  /** The page elements that hold turns, in reading order (used by capture and by the scroll sweep). */
  function messageItems(doc, P, G) {
    P = P || {};
    G = G || (root.BatonPlatforms && root.BatonPlatforms.GENERIC) || { user: [], assistant: [] };
    const scan = scanRoleAttrs(doc);
    const uniq = arr => Array.from(new Set(arr));
    const users = uniq(collect(doc, P.user).concat(collect(doc, G.user), scan.user));
    const assts = uniq(collect(doc, P.assistant).concat(collect(doc, G.assistant), scan.assistant));

    // Not turns: sidebars, the composer, dialogs, and screen-reader-only labels such as
    // ChatGPT's hidden "You said:" / "ChatGPT said:" headings.
    const SR_ONLY = /(^|\s)(sr-only|visually-hidden|screen-reader-only)(\s|$)/;
    const junk = el => !!el.closest('nav, aside, form, textarea, [contenteditable="true"], [role="dialog"], [role="navigation"]') ||
      SR_ONLY.test(cls(el)) || /^\s*[\w .-]{1,24} said:/i.test((el.textContent || '').slice(0, 40)) && (el.textContent || '').trim().length < 48;
    let items = users.map(el => ({ el, role: 'user' })).concat(assts.map(el => ({ el, role: 'assistant' })))
      .filter(it => !junk(it.el));
    // Drop elements nested inside another captured element of the same role (wrapper duplicates).
    items = items.filter(a => !items.some(b => b !== a && b.role === a.role && b.el.contains(a.el)));
    // A user bubble nested inside an assistant container (or vice versa) keeps the innermost.
    items = items.filter(a => !items.some(b => b !== a && a.el.contains(b.el) && b.role !== a.role));
    items.sort((a, b) => (a.el.compareDocumentPosition(b.el) & 4) ? -1 : 1);
    return items;
  }

  function buildCapture(doc, P, items, opts) {
    const messages = [];
    const usedIds = new Map();
    let lastKey = '';
    items.forEach((it, i) => {
      const contentEl = q(it.el, (P.content || {})[it.role]) || it.el;
      const plain = it.role === 'user' && P.userPlain !== false && !contentEl.querySelector('pre, table, ol, ul, h1, h2, h3');
      const b = plain ? plainBlocks(contentEl) : richBlocks(contentEl, P);
      if (!b.length) return;
      const timeEl = it.el.querySelector('time[datetime]');
      const msg = { id: msgId(it.el, it.role, b), role: it.role, blocks: b, time: timeEl ? timeEl.getAttribute('datetime') : null };
      const key = it.role + '|' + JSON.stringify(b).slice(0, 2000);
      if (key === lastKey) return; // duplicate turn rendered twice
      lastKey = key;
      const seen = usedIds.get(msg.id) || 0;
      usedIds.set(msg.id, seen + 1);
      if (seen) msg.id += '#' + (seen + 1); // two identical prompts ("continue") stay separate
      messages.push(msg);
    });

    const streaming = (P.streaming || []).some(s => { try { return !!doc.querySelector(s); } catch (e) { return false; } });
    const first = messages[0];
    const possiblyIncomplete = !!(first && first.role === 'assistant') || (!!P.virtualizes && messages.length >= 40);

    let title = chatTitle(doc, P);
    if (/^untitled chat$/i.test(title)) {
      const fu = messages.find(m => m.role === 'user');
      const line = fu && fu.blocks[0] && (fu.blocks[0].v || '').split('\n')[0].trim();
      if (line) title = line.length > 70 ? line.slice(0, 67).trim() + '…' : line;
    }
    return {
      platform: P.id || 'unknown',
      platformName: P.name || 'Unknown',
      title,
      url: (doc.location && doc.location.href) || opts.url || '',
      capturedAt: new Date().toISOString(),
      streaming,
      possiblyIncomplete,
      messages
    };
  }

  function chatTitle(doc, P) {
    for (const s of (P.title || ['title'])) {
      let el = null;
      try { el = doc.querySelector(s); } catch (e) { /* ignore */ }
      const t = el && (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && t.length < 200) return cleanTitle(t, P);
    }
    return cleanTitle(doc.title || 'Untitled chat', P);
  }

  function cleanTitle(t, P) {
    return t.replace(/\s*[|\-–—]\s*(ChatGPT|Claude|Gemini|Perplexity|DeepSeek|Grok|Copilot|Microsoft Copilot|Le Chat|Mistral AI|Qwen Chat|Meta AI)\s*$/i, '')
      .replace(/^(ChatGPT|Claude|Gemini|Google Gemini|Perplexity|DeepSeek|Grok|Copilot|Microsoft Copilot|Le Chat|Qwen Chat|Meta AI)(\s*[:|\-–—].*)?$/i, 'Untitled chat')
      .replace(/^(New chat|Sign in.*|Log in.*)$/i, 'Untitled chat') || 'Untitled chat';
  }

  const api = { capture, messageItems, blocks, codeText, rawText, safeHref, NOISE, cleanTitle };
  root.BatonExtract = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
