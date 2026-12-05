(async () => {
  'use strict';
  const R = window.BatonRender;
  const B = window.BatonBridge;
  const docEl = document.getElementById('doc');
  const sizeSel = document.getElementById('size');

  const id = decodeURIComponent(location.hash.slice(1));
  const payload = id ? await B.unstash(id) : null;
  if (!payload) {
    docEl.textContent = 'This preview has expired. Open ChatShift on the chat again.';
    return;
  }
  const s = Object.assign({}, B.DEFAULTS, payload.settings || {});
  const doc = R.prepare(payload.capture, {
    selectedIds: payload.selectedIds,
    includeUser: s.includeUser,
    redactions: payload.redactions || B.redactionRules(s),
    hideUrl: s.hideUrl,
    title: payload.title
  });
  if (!doc.messages.length) { docEl.textContent = 'No messages selected.'; return; }

  // Every value inside is escaped by BatonRender.toHTML; chat text and code are inert.
  docEl.innerHTML = R.toHTML(doc, { includeMeta: s.includeMeta, numbered: s.numbered });
  document.title = doc.title;

  function applySize(v) {
    document.getElementById('page-size').textContent = `@page { size: ${v === 'Letter' ? 'Letter' : 'A4'}; margin: 16mm 15mm; }`;
  }
  sizeSel.value = s.pageSize === 'Letter' ? 'Letter' : 'A4';
  applySize(sizeSel.value);
  sizeSel.addEventListener('change', async () => {
    applySize(sizeSel.value);
    await B.saveSettings({ pageSize: sizeSel.value });
  });

  document.getElementById('save').addEventListener('click', () => window.print());

  if (payload.autoPrint) {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    setTimeout(() => window.print(), 250);
  }
})();
