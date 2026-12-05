/*
 * ChatShift — renderers. Everything renders from the same block tree produced by
 * extract.js, so Markdown, PDF preview, Notion copy, ZIP and the handoff
 * prompt always agree. HTML output escapes every value: chat text and code
 * are inert, and nothing here loads a remote resource.
 */
(function (root) {
  'use strict';

  /* ---------------- helpers ---------------- */

  const esc = s => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const safeHref = h => (h && /^(https?:|mailto:)/i.test(String(h).trim())) ? String(h).trim() : null;

  function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return u; } }

  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  function sanitizeFilename(name, fallback) {
    let n = String(name || '').normalize('NFC')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/[\\/:*?"<>|#%&{}$!'`@+=]/g, '-')
      .replace(/\s+/g, ' ').trim()
      .replace(/^[.\-\s]+/, '').replace(/[.\s]+$/, '');
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = '_' + n;
    if (n.length > 100) {
      const m = n.match(/(\.[A-Za-z0-9]{1,10})$/);
      n = n.slice(0, 100 - (m ? m[1].length : 0)) + (m ? m[1] : '');
    }
    return n || fallback || 'file';
  }

  function slug(s) {
    return sanitizeFilename(String(s || 'chat').replace(/[^\p{L}\p{N}\- _]+/gu, ' ').trim().replace(/\s+/g, '-').slice(0, 60), 'chat');
  }

  function stamp(d) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
  }

  /* ---------------- selection, sources and redaction ---------------- */

  /**
   * Build the export document: selected messages in conversation order,
   * citations renumbered so only sources used by the selection appear and
   * repeated URLs share one number.
   */
  function prepare(capture, opts) {
    opts = opts || {};
    const sel = opts.selectedIds ? new Set(opts.selectedIds) : null;
    let messages = capture.messages.filter(m => !sel || sel.has(m.id));
    if (opts.includeUser === false) messages = messages.filter(m => m.role !== 'user');
    messages = clone(messages);
    if (opts.redactions && opts.redactions.length) messages = redactMessages(messages, opts.redactions);

    const sources = [];
    const byKey = new Map();
    const visit = node => {
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (!node || typeof node !== 'object') return;
      if (node.t === 'cite') {
        const key = node.href ? 'u:' + node.href.replace(/#.*$/, '') : 'l:' + node.label;
        let n = byKey.get(key);
        if (!n) {
          n = sources.length + 1;
          byKey.set(key, n);
          sources.push({ n, href: node.href, label: node.label, title: node.title || '' });
        }
        node.n = n;
        return;
      }
      for (const k of ['c', 'b', 'blocks', 'items', 'rows']) if (node[k]) visit(node[k]);
    };
    messages.forEach(m => visit(m.blocks));

    const url = opts.hideUrl ? '' : capture.url;
    return {
      title: opts.title || capture.title || 'Untitled chat',
      platform: capture.platformName || capture.platform,
      url,
      exportedAt: opts.now || new Date(),
      messages,
      sources,
      totalMessages: capture.messages.length
    };
  }

  /** rules: [{find: string, replace: string, regex?: bool}] — applied to all exported text. */
  function redactMessages(messages, rules) {
    const compiled = rules.filter(r => r && r.find).map(r => {
      let re;
      try { re = r.regex ? new RegExp(r.find, 'g') : new RegExp(r.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'); }
      catch (e) { re = null; }
      return re ? { re, rep: r.replace == null ? '[redacted]' : String(r.replace) } : null;
    }).filter(Boolean);
    const fix = s => compiled.reduce((acc, r) => acc.replace(r.re, r.rep), String(s));
    const hit = s => s && compiled.some(r => { r.re.lastIndex = 0; const h = r.re.test(s); r.re.lastIndex = 0; return h; });
    const walk = node => {
      if (Array.isArray(node)) return node.map(walk);
      if (!node || typeof node !== 'object') return node;
      const n = Object.assign({}, node);
      if (typeof n.v === 'string') n.v = fix(n.v);
      if (typeof n.text === 'string') n.text = fix(n.text);
      if (typeof n.label === 'string') n.label = fix(n.label);
      if (typeof n.title === 'string') n.title = fix(n.title);
      if (typeof n.alt === 'string') n.alt = fix(n.alt);
      if (n.href && hit(n.href)) {
        if (n.t === 'a') return { t: 'text', v: fix(flatText(n.c)) };
        n.href = null;
      }
      for (const k of ['c', 'b', 'blocks', 'items', 'rows']) if (n[k]) n[k] = walk(n[k]);
      return n;
    };
    return messages.map(m => Object.assign({}, m, { blocks: walk(m.blocks) }));
  }

  const PRESET_REDACTIONS = {
    emails: { find: '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}', replace: '[email]', regex: true },
    phones: { find: '(?<![\\w])(?:\\+?\\d[\\d\\s().-]{8,}\\d)(?![\\w])', replace: '[phone]', regex: true },
    keys: { find: '\\b(?:sk|pk|rk|ghp|gho|xox[abp]|AKIA)[-_A-Za-z0-9]{12,}\\b', replace: '[secret]', regex: true }
  };

  function flatText(inl) {
    let s = '';
    (inl || []).forEach(n => {
      if (n.t === 'text') s += n.v;
      else if (n.t === 'code' || n.t === 'math') s += n.v;
      else if (n.t === 'br') s += '\n';
      else if (n.t === 'cite') s += '';
      else if (n.t === 'img') s += `[${n.alt}]`;
      else if (n.c) s += flatText(n.c);
    });
    return s;
  }

  function firstLine(blocks) {
    for (const b of blocks || []) {
      let s = '';
      if (b.t === 'plain' || b.t === 'math') s = b.v;
      else if (b.t === 'code') s = (b.label || b.lang || 'code') + ': ' + b.text;
      else if (b.c) s = flatText(b.c);
      else if (b.items) s = firstLine(b.items[0] || []);
      else if (b.b) s = firstLine(b.b);
      else if (b.rows) s = b.rows[0].map(flatText).join(' | ');
      s = (s || '').split('\n').find(x => x.trim()) || '';
      if (s.trim()) return s.trim();
    }
    return '';
  }

  /* ---------------- Markdown ---------------- */

  function mdEscape(s) {
    return String(s)
      .replace(/\\/g, '\\\\')
      .replace(/([`*\[\]<>])/g, '\\$1')
      .replace(/(^|[^\p{L}\p{N}])_/gu, '$1\\_')
      .replace(/_(?=$|[^\p{L}\p{N}])/gu, '\\_');
  }

  function fenceFor(text) {
    const runs = String(text).match(/`{3,}|~{3,}/g) || [];
    const longest = runs.reduce((m, r) => r[0] === '`' ? Math.max(m, r.length) : m, 0);
    return '`'.repeat(Math.max(3, longest + 1));
  }

  function inlineCodeMd(v) {
    const runs = v.match(/`+/g) || [];
    const n = runs.reduce((m, r) => Math.max(m, r.length), 0) + 1;
    const tick = '`'.repeat(n);
    const pad = /^`|`$/.test(v) || /^ .* $/.test(v) ? ' ' : '';
    return tick + pad + v + pad + tick;
  }

  function inlMd(inl, ctx) {
    return (inl || []).map(n => {
      switch (n.t) {
        case 'text': return mdEscape(n.v);
        case 'b': { const s = inlMd(n.c, ctx); return s.trim() ? `**${s}**` : s; }
        case 'i': { const s = inlMd(n.c, ctx); return s.trim() ? `*${s}*` : s; }
        case 's': { const s = inlMd(n.c, ctx); return s.trim() ? `~~${s}~~` : s; }
        case 'code': return inlineCodeMd(n.v);
        case 'math': return `$${n.v}$`;
        case 'br': return '  \n';
        case 'img': return `[Image: ${mdEscape(n.alt)}]`;
        case 'a': {
          const label = inlMd(n.c, ctx) || mdEscape(n.href);
          return n.href ? `[${label}](<${n.href.replace(/>/g, '%3E')}>)` : label;
        }
        case 'cite': return n.href ? `[[${n.n}]](<${n.href.replace(/>/g, '%3E')}>)` : `[${n.n}]`;
        default: return '';
      }
    }).join('');
  }

  function blocksMd(blocks, ctx, indent) {
    indent = indent || '';
    const out = [];
    for (const b of blocks || []) {
      switch (b.t) {
        case 'p': out.push(inlMd(b.c, ctx)); break;
        case 'plain': out.push(b.v); break;
        case 'h': out.push('#'.repeat(Math.min(6, b.level)) + ' ' + inlMd(b.c, ctx)); break;
        case 'hr': out.push('---'); break;
        case 'math': out.push('$$\n' + b.v + '\n$$'); break;
        case 'img': out.push(`[Image: ${mdEscape(b.alt)}]`); break;
        case 'code': {
          const f = fenceFor(b.text);
          out.push(f + (b.lang || '') + '\n' + b.text + '\n' + f);
          break;
        }
        case 'quote': {
          const inner = blocksMd(b.b, ctx);
          out.push(inner.split('\n').map(l => l ? '> ' + l : '>').join('\n'));
          break;
        }
        case 'list': {
          const lines = b.items.map((item, i) => {
            const marker = b.ordered ? `${(b.start || 1) + i}. ` : '- ';
            const pad = ' '.repeat(marker.length);
            // tight list: a nested list follows its paragraph on the next line
            const body = item.map((blk, k) => {
              const md = blocksMd([blk], ctx);
              const prev = item[k - 1];
              return k === 0 ? md : ((blk.t === 'list' && prev && prev.t === 'p') ? '\n' : '\n\n') + md;
            }).join('');
            return marker + body.split('\n').map((l, j) => (j === 0 || !l) ? l : pad + l).join('\n');
          });
          out.push(lines.join('\n'));
          break;
        }
        case 'table': {
          const rows = b.rows.map(r => r.map(c => inlMd(c, ctx).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')));
          const width = Math.max(...rows.map(r => r.length));
          const pad = r => r.concat(Array(width - r.length).fill(''));
          const head = b.head ? pad(rows.shift()) : Array(width).fill('');
          const lines = ['| ' + head.join(' | ') + ' |', '|' + Array(width).fill(' --- ').join('|') + '|'];
          rows.forEach(r => lines.push('| ' + pad(r).join(' | ') + ' |'));
          out.push(lines.join('\n'));
          break;
        }
        default: break;
      }
    }
    return out.join('\n\n').split('\n').map(l => l ? indent + l : l).join('\n');
  }

  function yamlStr(s) { return JSON.stringify(String(s == null ? '' : s)); }

  function roleName(m, platform) { return m.role === 'user' ? 'User' : (platform || 'Assistant'); }

  function toMarkdown(doc, settings) {
    settings = settings || {};
    const parts = [];
    if (settings.includeMeta !== false) {
      parts.push(['---',
        'title: ' + yamlStr(doc.title),
        'platform: ' + yamlStr(doc.platform),
        doc.url ? 'url: ' + yamlStr(doc.url) : null,
        'exported_on: ' + yamlStr(doc.exportedAt.toISOString()),
        'messages: ' + doc.messages.length,
        '---'].filter(Boolean).join('\n'));
    }
    parts.push('# ' + doc.title.replace(/\n/g, ' '));
    let turn = 0;
    doc.messages.forEach(m => {
      if (m.role === 'user' || turn === 0) turn++;
      const who = roleName(m, doc.platform);
      const head = settings.numbered ? `### ${turn}. ${who}` : `### ${who}`;
      const t = settings.includeMeta !== false && m.time ? `\n*${m.time}*` : '';
      parts.push(head + t + '\n\n' + blocksMd(m.blocks, {}));
    });
    if (doc.sources.length) parts.push(sourcesMd(doc));
    return parts.join('\n\n') + '\n';
  }

  function sourcesMd(doc) {
    return '## Sources\n\n' + doc.sources.map(s => {
      const label = mdEscape(s.title || (s.href ? hostOf(s.href) : s.label));
      return s.href ? `${s.n}. [${label}](<${s.href.replace(/>/g, '%3E')}>)` : `${s.n}. ${label} (no link shown on the page)`;
    }).join('\n');
  }

  /* ---------------- HTML (preview, PDF, rich-text clipboard) ---------------- */

  function inlHtml(inl) {
    return (inl || []).map(n => {
      switch (n.t) {
        case 'text': return esc(n.v);
        case 'b': return '<strong>' + inlHtml(n.c) + '</strong>';
        case 'i': return '<em>' + inlHtml(n.c) + '</em>';
        case 's': return '<del>' + inlHtml(n.c) + '</del>';
        case 'code': return '<code>' + esc(n.v) + '</code>';
        case 'math': return '<code class="math">' + esc(n.v) + '</code>';
        case 'br': return '<br>';
        case 'img': return '<span class="img">[Image: ' + esc(n.alt) + ']</span>';
        case 'a': {
          const h = safeHref(n.href);
          return h ? `<a href="${esc(h)}" target="_blank" rel="noopener noreferrer">${inlHtml(n.c)}</a>` : inlHtml(n.c);
        }
        case 'cite': {
          const h = safeHref(n.href);
          return h ? `<sup class="cite"><a href="${esc(h)}" target="_blank" rel="noopener noreferrer">[${n.n}]</a></sup>`
            : `<sup class="cite">[${n.n}]</sup>`;
        }
        default: return '';
      }
    }).join('');
  }

  function blocksHtml(blocks) {
    return (blocks || []).map(b => {
      switch (b.t) {
        case 'p': return '<p>' + inlHtml(b.c) + '</p>';
        case 'plain': return '<div class="plain">' + esc(b.v) + '</div>';
        case 'h': { const l = Math.min(6, Math.max(1, b.level + 1)); return `<h${l}>${inlHtml(b.c)}</h${l}>`; }
        case 'hr': return '<hr>';
        case 'math': return '<pre class="math"><code>' + esc(b.v) + '</code></pre>';
        case 'img': return '<p class="img">[Image: ' + esc(b.alt) + ']</p>';
        case 'code': {
          const label = b.label || b.lang;
          return '<figure class="code">' + (label ? `<figcaption>${esc(label)}</figcaption>` : '') +
            `<pre><code${b.lang ? ` data-lang="${esc(b.lang)}"` : ''}>${esc(b.text)}</code></pre></figure>`;
        }
        case 'quote': return '<blockquote>' + blocksHtml(b.b) + '</blockquote>';
        case 'list': {
          const tag = b.ordered ? 'ol' : 'ul';
          const start = b.ordered && b.start && b.start !== 1 ? ` start="${+b.start}"` : '';
          return `<${tag}${start}>` + b.items.map(it => '<li>' + blocksHtml(it) + '</li>').join('') + `</${tag}>`;
        }
        case 'table': {
          const rows = b.rows.slice();
          let h = '<div class="table-wrap"><table>';
          if (b.head) h += '<thead><tr>' + rows.shift().map(c => '<th>' + inlHtml(c) + '</th>').join('') + '</tr></thead>';
          h += '<tbody>' + rows.map(r => '<tr>' + r.map(c => '<td>' + inlHtml(c) + '</td>').join('') + '</tr>').join('') + '</tbody>';
          return h + '</table></div>';
        }
        default: return '';
      }
    }).join('\n');
  }

  function fmtDate(d) {
    try { return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); } catch (e) { return d.toISOString(); }
  }

  /** Body markup for preview / print. */
  function toHTML(doc, settings) {
    settings = settings || {};
    let h = '<header class="doc-head"><h1>' + esc(doc.title) + '</h1>';
    if (settings.includeMeta !== false) {
      h += '<p class="meta"><span>' + esc(doc.platform) + '</span> · <span>Exported on ' + esc(fmtDate(doc.exportedAt)) +
        '</span> · <span>' + doc.messages.length + ' message' + (doc.messages.length === 1 ? '' : 's') + '</span>';
      const u = safeHref(doc.url);
      if (u) h += '<br><a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + esc(u) + '</a>';
      h += '</p>';
    }
    h += '</header>';
    let turn = 0;
    doc.messages.forEach(m => {
      if (m.role === 'user' || turn === 0) turn++;
      const who = roleName(m, doc.platform);
      h += `<section class="msg ${m.role === 'user' ? 'user' : 'assistant'}"><div class="who">` +
        (settings.numbered ? turn + '. ' : '') + esc(who) +
        (settings.includeMeta !== false && m.time ? ' <time>' + esc(m.time) + '</time>' : '') +
        '</div><div class="body">' + blocksHtml(m.blocks) + '</div></section>';
    });
    if (doc.sources.length) {
      h += '<section class="sources"><h2>Sources</h2><ol>' + doc.sources.map(s => {
        const u = safeHref(s.href);
        const label = esc(s.title || (u ? hostOf(u) : s.label));
        return `<li value="${s.n}">` + (u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${label}</a> <span class="url">${esc(u)}</span>`
          : label + ' <span class="url">(no link shown on the page)</span>') + '</li>';
      }).join('') + '</ol></section>';
    }
    return h;
  }

  /* ---------------- Notion ---------------- */

  function toNotion(doc, settings) {
    settings = settings || {};
    const md = [];
    md.push('# ' + doc.title);
    if (settings.includeMeta !== false) {
      md.push('> 📎 **' + mdEscape(doc.platform) + '** · Exported on ' + fmtDate(doc.exportedAt) + (doc.url ? ' · [Original chat](<' + doc.url + '>)' : ''));
    }
    let turn = 0;
    doc.messages.forEach(m => {
      if (m.role === 'user' || turn === 0) turn++;
      md.push('---');
      const icon = m.role === 'user' ? '🧑' : '🤖';
      md.push(`> ${icon} **${settings.numbered ? turn + '. ' : ''}${mdEscape(roleName(m, doc.platform))}**`);
      md.push(blocksMd(m.blocks, {}));
    });
    if (doc.sources.length) { md.push('---'); md.push(sourcesMd(doc)); }
    const text = md.join('\n\n') + '\n';

    let html = '<h1>' + esc(doc.title) + '</h1>';
    if (settings.includeMeta !== false) html += '<p><em>' + esc(doc.platform) + ' · Exported on ' + esc(fmtDate(doc.exportedAt)) + '</em></p>';
    turn = 0;
    doc.messages.forEach(m => {
      if (m.role === 'user' || turn === 0) turn++;
      html += '<hr><h3>' + (m.role === 'user' ? '🧑 ' : '🤖 ') + (settings.numbered ? turn + '. ' : '') + esc(roleName(m, doc.platform)) + '</h3>' + blocksHtml(m.blocks);
    });
    if (doc.sources.length) {
      html += '<hr><h2>Sources</h2><ol>' + doc.sources.map(s => {
        const u = safeHref(s.href);
        return '<li>' + (u ? `<a href="${esc(u)}">${esc(s.title || hostOf(u))}</a>` : esc(s.label)) + '</li>';
      }).join('') + '</ol>';
    }
    return { text, html };
  }

  /* ---------------- code files ---------------- */

  const EXT = {
    python: 'py', py: 'py', python3: 'py', javascript: 'js', js: 'js', jsx: 'jsx', typescript: 'ts', ts: 'ts', tsx: 'tsx',
    java: 'java', c: 'c', h: 'h', cpp: 'cpp', 'c++': 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'hpp', csharp: 'cs', 'c#': 'cs', cs: 'cs',
    go: 'go', golang: 'go', rust: 'rs', rs: 'rs', ruby: 'rb', rb: 'rb', php: 'php', swift: 'swift', kotlin: 'kt', kt: 'kt',
    scala: 'scala', r: 'r', dart: 'dart', lua: 'lua', perl: 'pl', bash: 'sh', sh: 'sh', shell: 'sh', zsh: 'sh', powershell: 'ps1',
    ps1: 'ps1', bat: 'bat', cmd: 'bat', html: 'html', xml: 'xml', svg: 'svg', css: 'css', scss: 'scss', sass: 'sass', less: 'less',
    json: 'json', jsonc: 'json', yaml: 'yaml', yml: 'yml', toml: 'toml', ini: 'ini', sql: 'sql', markdown: 'md', md: 'md',
    dockerfile: 'Dockerfile', makefile: 'Makefile', cmake: 'cmake', graphql: 'graphql', vue: 'vue', svelte: 'svelte',
    matlab: 'm', julia: 'jl', haskell: 'hs', elixir: 'ex', erlang: 'erl', clojure: 'clj', fsharp: 'fs', vb: 'vb', asm: 'asm',
    assembly: 'asm', verilog: 'v', vhdl: 'vhd', solidity: 'sol', latex: 'tex', tex: 'tex', arduino: 'ino', diff: 'diff',
    text: 'txt', plaintext: 'txt', txt: 'txt', csv: 'csv', env: 'env', nginx: 'conf', apache: 'conf', terraform: 'tf', hcl: 'tf'
  };
  const KNOWN_EXT = new Set(Object.values(EXT).concat(['mjs', 'cjs', 'hh', 'cxx', 'conf', 'cfg', 'properties', 'gradle', 'lock']));

  function extFor(lang) {
    if (!lang) return 'txt';
    return EXT[String(lang).toLowerCase()] || 'txt';
  }

  const NAME_COMMENT = /^\s*(?:\/\/|#|--|;|%|\/\*+|<!--|\{-|REM\s)\s*(?:file(?:name)?\s*[:=]\s*)?([\w][\w.\-/]*\.[A-Za-z0-9]{1,10})\s*(?:\*\/|-->|-\})?\s*$/i;

  function nameFromCode(b) {
    if (b.label && /^[\w][\w.\-/]*\.[A-Za-z0-9]{1,10}$/.test(b.label)) return b.label.split('/').pop();
    const first = (b.text.split('\n').find(l => l.trim()) || '');
    const m = first.match(NAME_COMMENT);
    if (m) {
      const base = m[1].split('/').pop();
      const ext = base.split('.').pop().toLowerCase();
      if (KNOWN_EXT.has(ext) || /file(name)?\s*[:=]/i.test(first)) return base;
    }
    if (extFor(b.lang) === 'java' || /^\s*(package|import)\s+[\w.]+;/m.test(b.text) && /\bclass\b/.test(b.text)) {
      const pub = b.text.match(/^\s*public\s+(?:(?:final|abstract|sealed|static|strictfp)\s+)*(?:class|interface|enum|record|@interface)\s+([A-Za-z_$][\w$]*)/m);
      if (pub) return pub[1] + '.java';
    }
    return null;
  }

  /** All fenced code in the given messages → proposed files. */
  function codeFiles(messages) {
    const files = [];
    let unnamed = 0;
    const walk = (blocks, msg) => (blocks || []).forEach(b => {
      if (b.t === 'code') {
        if (!b.text.trim()) return;
        let name = nameFromCode(b);
        const lang = b.lang || '';
        if (!name) { unnamed++; name = `snippet-${String(unnamed).padStart(2, '0')}.${extFor(lang)}`; }
        if (/^(Dockerfile|Makefile)$/i.test(extFor(lang)) && /^snippet-/.test(name)) name = extFor(lang);
        files.push({ name: sanitizeFilename(name, 'snippet.txt'), lang: lang || 'text', text: b.text, messageId: msg.id,
          preview: b.text.split('\n').slice(0, 4).join('\n') });
      }
      if (b.items) b.items.forEach(it => walk(it, msg));
      if (b.b) walk(b.b, msg);
    });
    messages.forEach(m => walk(m.blocks, m));
    return dedupeNames(files);
  }

  function dedupeNames(files) {
    const used = new Map();
    return files.map(f => {
      let name = sanitizeFilename(f.name, 'snippet.txt');
      const key = name.toLowerCase();
      if (used.has(key)) {
        const dot = name.lastIndexOf('.');
        const base = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : '';
        let i = used.get(key) + 1;
        while (used.has((base + '-' + i + ext).toLowerCase())) i++;
        used.set(key, i);
        name = base + '-' + i + ext;
      }
      used.set(name.toLowerCase(), used.get(name.toLowerCase()) || 1);
      return Object.assign({}, f, { name });
    });
  }

  /* ---------------- handoff prompt ---------------- */

  function plainOf(blocks) {
    // Markdown is the most portable format for another AI to read.
    return blocksMd(blocks, {});
  }

  function truncate(s, n) {
    if (s.length <= n) return s;
    const cut = s.slice(0, n);
    return cut.slice(0, Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('. ') + 1, n - 200)) + '\n…[trimmed]';
  }

  /**
   * mode: 'full' | 'compact' | 'recent'
   *  full    – every selected message
   *  compact – all user prompts, older answers trimmed, latest answer and latest code in full
   *  recent  – last N turns in full
   */
  function handoffPrompt(doc, opts) {
    opts = opts || {};
    const mode = opts.mode || 'compact';
    if (mode === 'smart') return smartHandoff(doc, opts);
    const msgs = doc.messages;
    let body = [];
    if (mode === 'recent') {
      const n = Math.max(1, opts.lastTurns || 4);
      let turns = 0, start = msgs.length;
      for (let i = msgs.length - 1; i >= 0; i--) { start = i; if (msgs[i].role === 'user' && ++turns >= n) break; }
      body = msgs.slice(start).map(m => ({ m, text: plainOf(m.blocks) }));
    } else if (mode === 'compact') {
      const lastAsst = msgs.map(m => m.role).lastIndexOf('assistant');
      body = msgs.map((m, i) => {
        if (m.role === 'user' || i === lastAsst) return { m, text: plainOf(m.blocks) };
        // Trim prose but keep code out of the trimmed part; code is appended once below.
        const prose = plainOf(m.blocks.filter(b => b.t !== 'code'));
        const codeCount = m.blocks.filter(b => b.t === 'code').length;
        return { m, text: truncate(prose, 700) + (codeCount ? `\n[${codeCount} code block${codeCount > 1 ? 's' : ''} — latest versions are listed under "Code so far"]` : '') };
      });
    } else {
      body = msgs.map(m => ({ m, text: plainOf(m.blocks) }));
    }

    const lines = [];
    lines.push(`I'm continuing a conversation that I started on ${doc.platform}${opts.reason ? ' (' + opts.reason + ')' : ''}. ` +
      'The transcript is below. Read it, treat it as our shared history, and carry on from where it stops. ' +
      "Don't summarise it back to me unless I ask.");
    if (doc.title && !/^untitled/i.test(doc.title)) lines.push(`Topic: ${doc.title}`);
    lines.push('');
    lines.push('=== CONVERSATION SO FAR ===');
    body.forEach(({ m, text }) => {
      lines.push('');
      lines.push(m.role === 'user' ? '[ME]' : `[${doc.platform.toUpperCase()}]`);
      lines.push(text);
    });

    if (mode === 'compact') {
      const files = latestCodeByName(codeFiles(msgs));
      const lastAsst = msgs.map(m => m.role).lastIndexOf('assistant');
      const inLast = new Set(lastAsst >= 0 ? codeFiles([msgs[lastAsst]]).map(f => f.text) : []);
      const extra = files.filter(f => !inLast.has(f.text));
      if (extra.length) {
        lines.push('');
        lines.push('=== CODE SO FAR (latest version of each file) ===');
        extra.forEach(f => {
          const fence = fenceFor(f.text);
          lines.push('', `${f.name}:`, fence + (f.lang && f.lang !== 'text' ? f.lang : ''), f.text, fence);
        });
      }
    }

    const lastUser = [...msgs].reverse().find(m => m.role === 'user');
    lines.push('');
    lines.push('=== WHERE WE LEFT OFF ===');
    const lastMsg = msgs[msgs.length - 1];
    if (lastMsg && lastMsg.role === 'user') {
      lines.push('My last message has not been answered yet. Please answer it now:');
      lines.push(truncate(plainOf(lastMsg.blocks), 1500));
    } else if (lastUser) {
      lines.push('My last request was: "' + truncate(firstLine(lastUser.blocks) || plainOf(lastUser.blocks), 400) + '"');
      lines.push(opts.nextStep ? opts.nextStep : 'Reply "Ready" and wait for my next message.');
    }
    const text = lines.join('\n');
    return { text, tokens: estimateTokens(text) };
  }

  /**
   * Simple mode: bring as much context as fits the budget.
   * full transcript → compact (all prompts, trimmed older answers, latest code) → fewer recent turns.
   * Returns {text, tokens, mode, turns, trimmed}.
   */
  function smartHandoff(doc, opts) {
    opts = opts || {};
    const budget = opts.budget || 24000;
    const full = handoffPrompt(doc, { mode: 'full' });
    if (full.tokens <= budget) return Object.assign(full, { mode: 'full', trimmed: false });
    const compact = handoffPrompt(doc, { mode: 'compact' });
    if (compact.tokens <= budget) return Object.assign(compact, { mode: 'compact', trimmed: true });
    const userTurns = doc.messages.filter(m => m.role === 'user').length;
    let lo = 1, hi = Math.max(1, userTurns), best = handoffPrompt(doc, { mode: 'recent', lastTurns: 1 });
    best.turns = 1;
    while (lo <= hi) {                      // largest number of recent turns that still fits
      const mid = (lo + hi) >> 1;
      const r = handoffPrompt(doc, { mode: 'recent', lastTurns: mid });
      if (r.tokens <= budget) { best = r; best.turns = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return Object.assign(best, { mode: 'recent', trimmed: true });
  }

  function latestCodeByName(files) {
    const map = new Map();
    files.forEach(f => { if (!/^snippet-/.test(f.name)) map.set(f.name.toLowerCase(), f); });
    const unnamed = files.filter(f => /^snippet-/.test(f.name)).slice(-3);
    return Array.from(map.values()).concat(unnamed);
  }

  function estimateTokens(s) {
    // ~4 chars/token for English, ~1.5 for CJK; good enough for a fit warning.
    const cjk = (String(s).match(/[぀-ヿ㐀-鿿가-힯]/g) || []).length;
    return Math.ceil((s.length - cjk) / 4 + cjk / 1.5);
  }

  /* ---------------- bundle ---------------- */

  function baseName(doc) { return slug(doc.title) + '_' + stamp(doc.exportedAt); }

  function bundleFiles(doc, settings, extras) {
    extras = extras || {};
    const base = baseName(doc);
    const files = [
      { name: `${base}/conversation.md`, data: toMarkdown(doc, settings) },
      { name: `${base}/conversation.html`, data: standaloneHtml(doc, settings, extras.css || '') }
    ];
    if (doc.sources.length) files.push({ name: `${base}/sources.md`, data: sourcesMd(doc) + '\n' });
    const code = extras.codeFiles || codeFiles(doc.messages);
    code.forEach(f => files.push({ name: `${base}/code/${f.name}`, data: f.text.endsWith('\n') ? f.text : f.text + '\n' }));
    files.push({ name: `${base}/handoff-prompt.txt`, data: handoffPrompt(doc, { mode: settings.handoffMode || 'compact' }).text + '\n' });
    return files;
  }

  /** Self-contained offline HTML file (no scripts, no remote resources). */
  function standaloneHtml(doc, settings, css) {
    return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(doc.title) + '</title>' +
      '<style>' + css + '</style></head><body><main class="page">' + toHTML(doc, settings) +
      '</main></body></html>\n';
  }

  const api = {
    esc, prepare, redactMessages, PRESET_REDACTIONS, toMarkdown, toHTML, toNotion, codeFiles, dedupeNames,
    sanitizeFilename, handoffPrompt, smartHandoff, estimateTokens, bundleFiles, standaloneHtml, baseName, firstLine, flatText,
    extFor, slug, stamp
  };
  root.BatonRender = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
