/*
 * ChatShift — service worker. Holds a pending handoff prompt for the tab it opened
 * and hands it to that tab's content script once. Nothing leaves the browser.
 */
'use strict';

const PENDING_TTL_MS = 3 * 60 * 1000;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;

  if (msg.type === 'baton:open-handoff') {
    (async () => {
      const tab = await chrome.tabs.create({ url: msg.url, active: true });
      await chrome.storage.session.set({ ['handoff:' + tab.id]: { text: msg.text, at: Date.now() } });
      sendResponse({ ok: true, tabId: tab.id });
    })().catch(e => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }

  if (msg.type === 'baton:handoff-pending') {
    const tabId = sender.tab && sender.tab.id;
    if (tabId == null) { sendResponse({}); return false; }
    const key = 'handoff:' + tabId;
    chrome.storage.session.get(key).then(r => {
      const p = r[key];
      if (p && Date.now() - p.at < PENDING_TTL_MS) sendResponse({ text: p.text });
      else sendResponse({});
    });
    return true;
  }

  if (msg.type === 'baton:handoff-done') {
    const tabId = sender.tab && sender.tab.id;
    if (tabId != null) chrome.storage.session.remove('handoff:' + tabId);
    return false;
  }

  if (msg.type === 'baton:open-page') {
    // Review / print pages receive data through storage.session, keyed by id.
    chrome.tabs.create({ url: chrome.runtime.getURL(msg.page) + '#' + encodeURIComponent(msg.id) })
      .then(t => sendResponse({ ok: true, tabId: t.id }));
    return true;
  }
  return false;
});

chrome.tabs.onRemoved.addListener(tabId => { chrome.storage.session.remove('handoff:' + tabId); });

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.session.setAccessLevel && chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
});
