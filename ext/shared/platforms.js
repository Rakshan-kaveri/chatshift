/*
 * ChatShift — platform definitions.
 * Each platform lists several selector fallbacks (data-testid, ARIA, semantic
 * tags, structural hints) so one CSS rename on a site does not break capture.
 * Loaded as a classic script in content scripts and extension pages.
 */
(function (root) {
  'use strict';

  const PLATFORMS = [
    {
      id: 'chatgpt',
      name: 'ChatGPT',
      hosts: ['chatgpt.com', 'chat.openai.com'],
      newChat: 'https://chatgpt.com/',
      color: '#10A37F',
      // signed-in (Dec 2026): [data-accepted-prompt-id] / [data-chatgpt-assistant-response]
      // signed-out (Dec 2026): li[data-message-role]; older: [data-message-author-role]
      user: ['[data-accepted-prompt-id]', 'li[data-message-role="user"]', '[data-message-role="user"]', '[data-message-author-role="user"]'],
      assistant: ['[data-chatgpt-assistant-response]', 'li[data-message-role="assistant"]', '[data-message-role="assistant"]', '[data-message-author-role="assistant"]'],
      content: {
        user: ['[data-user-message-bubble]', '[data-user-message-copy]', '.whitespace-pre-wrap', '[data-message-content]'],
        assistant: ['[data-response-body]', '[data-assistant-markdown-root]', '[data-assistant-markdown]', '.markdown', '.prose', '[data-message-content]']
      },
      userPlain: true,
      streaming: ['[data-talvt-turn-state]:not([data-talvt-turn-state="complete"])', 'li[data-message-role="assistant"]:not([data-message-complete])', 'button[data-testid="stop-button"]', 'button[aria-label="Stop streaming"]', 'button[aria-label="Stop generating"]', '.result-streaming'],
      scroller: ['ol[data-conversation-transcript]', 'main [class*="overflow-y-auto"]', 'main'],
      title: ['nav a[aria-current="page"]', 'nav [data-active] a', 'title'],
      composer: ['#prompt-textarea', 'textarea[name="prompt"]', 'textarea[aria-label*="ChatGPT" i]', 'div[contenteditable="true"].ProseMirror', 'textarea[name="prompt-textarea"]', 'form textarea'],
      virtualizes: true
    },
    {
      id: 'claude',
      name: 'Claude',
      hosts: ['claude.ai'],
      newChat: 'https://claude.ai/new',
      color: '#D97757',
      user: ['[data-testid="user-message"]', '.font-user-message', '[data-testid="human-message"]'],
      assistant: ['.font-claude-response', '.font-claude-message', '[data-testid="assistant-message"]', '[data-is-streaming]'],
      content: {
        user: [],
        assistant: ['.standard-markdown', '.progressive-markdown', '.grid-cols-1']
      },
      userPlain: true,
      streaming: ['[data-is-streaming="true"]', 'button[aria-label="Stop response"]'],
      scroller: ['[class*="overflow-y-scroll"]', '[class*="overflow-y-auto"]', 'main'],
      title: ['[data-testid="chat-title-button"]', 'button[data-testid="chat-menu-trigger"]', 'title'],
      composer: ['div[contenteditable="true"].ProseMirror', '[data-testid="chat-input"]', 'fieldset div[contenteditable="true"]', 'textarea'],
      virtualizes: true
    },
    {
      id: 'gemini',
      name: 'Gemini',
      hosts: ['gemini.google.com'],
      newChat: 'https://gemini.google.com/app',
      color: '#4285F4',
      user: ['user-query', '[data-test-id="user-query"]'],
      assistant: ['model-response', '[data-test-id="model-response"]'],
      content: {
        user: ['.query-text', '.user-query-container'],
        assistant: ['message-content .markdown', '.model-response-text', 'message-content']
      },
      userPlain: true,
      streaming: ['button[aria-label*="Stop" i].send-button', '.stop-icon', 'model-response [aria-busy="true"]'],
      scroller: ['infinite-scroller', '#chat-history', '.chat-history', 'main'],
      title: ['.conversation.selected .conversation-title', '[data-test-id="conversation-title"]', 'title'],
      composer: ['rich-textarea .ql-editor', 'div[contenteditable="true"][role="textbox"]', 'textarea'],
      virtualizes: true
    },
    {
      id: 'perplexity',
      name: 'Perplexity',
      hosts: ['perplexity.ai', 'www.perplexity.ai'],
      newChat: 'https://www.perplexity.ai/',
      color: '#20B8CD',
      user: ['[data-message-bubble="right"]', '[class*="group/user-bubble"]', '[class*="group/query"]', 'h1[class*="query"]', '[data-testid="query"]'],
      assistant: ['.prose[data-renderer="lm"]', '[id^="markdown-content-"]', '[data-testid="answer"]'],
      content: { user: ['[data-renderer="lm"]', '.whitespace-pre-line', '.whitespace-pre-wrap'], assistant: ['.prose', '[id^="markdown-content-"]'] },
      userPlain: true,
      citation: ['[data-pplx-citation]', '.citation', '[class*="citation"]'],
      streaming: ['button[aria-label*="Stop" i]', '[data-testid="stop-generating-response-button"]'],
      scroller: ['.scrollable-container', 'main', 'body'],
      title: ['title', 'h1'],
      composer: ['#ask-input', '[role="textbox"][contenteditable="true"]', 'textarea[placeholder]', 'div[contenteditable="true"]'],
      virtualizes: false
    },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      hosts: ['chat.deepseek.com'],
      newChat: 'https://chat.deepseek.com/',
      color: '#4D6BFE',
      user: ['.ds-message:not(:has(.ds-markdown))', '[data-role="user"]'],
      assistant: ['.ds-message:has(.ds-markdown)', '[data-role="assistant"]'],
      content: { user: [], assistant: ['.ds-markdown'] },
      userPlain: true,
      streaming: ['.ds-markdown--streaming', 'div[role="button"] svg rect'],
      scroller: ['.ds-scroll-area', 'main'],
      title: ['title'],
      composer: ['textarea#chat-input', 'textarea'],
      virtualizes: false
    },
    {
      id: 'grok',
      name: 'Grok',
      hosts: ['grok.com'],
      newChat: 'https://grok.com/',
      color: '#1F2937',
      user: ['.items-end .message-bubble', '[data-testid="user-message"]'],
      assistant: ['.items-start .message-bubble', '[data-testid="assistant-message"]'],
      content: { user: [], assistant: ['.response-content-markdown', '.prose'] },
      userPlain: true,
      streaming: ['button[aria-label*="Stop" i]'],
      scroller: ['main [class*="overflow-y-auto"]', 'main'],
      title: ['title'],
      composer: ['textarea', 'div[contenteditable="true"]'],
      virtualizes: false
    },
    {
      id: 'copilot',
      name: 'Microsoft Copilot',
      hosts: ['copilot.microsoft.com'],
      newChat: 'https://copilot.microsoft.com/',
      color: '#2CA6E0',
      user: ['[data-content="user-message"]', '[data-testid="user-message"]'],
      assistant: ['[data-content="ai-message"]', '[data-testid="ai-message"]'],
      content: { user: [], assistant: [] },
      userPlain: true,
      streaming: ['button[aria-label*="Stop" i]'],
      scroller: ['main'],
      title: ['title'],
      composer: ['textarea#userInput', 'textarea'],
      virtualizes: false
    },
    {
      id: 'mistral',
      name: 'Le Chat (Mistral)',
      hosts: ['chat.mistral.ai'],
      newChat: 'https://chat.mistral.ai/chat',
      color: '#FA520F',
      user: ['[data-message-author-role="user"]', '[data-role="user"]'],
      assistant: ['[data-message-author-role="assistant"]', '[data-role="assistant"]'],
      content: { user: [], assistant: ['.markdown-container', '.prose'] },
      userPlain: true,
      streaming: ['button[aria-label*="Stop" i]'],
      scroller: ['main'],
      title: ['title'],
      composer: ['textarea', 'div[contenteditable="true"]'],
      virtualizes: false
    },
    {
      id: 'qwen',
      name: 'Qwen Chat',
      hosts: ['chat.qwen.ai'],
      newChat: 'https://chat.qwen.ai/',
      color: '#615CED',
      user: ['.user-message', '[data-role="user"]'],
      assistant: ['.response-message-content', '.chat-response-message', '[data-role="assistant"]'],
      content: { user: [], assistant: ['.markdown-content-container', '.markdown-prose'] },
      userPlain: true,
      streaming: ['button[aria-label*="Stop" i]', '.stop-button'],
      scroller: ['#messages-container', 'main'],
      title: ['title'],
      composer: ['textarea#chat-input', 'textarea'],
      virtualizes: false
    },
    {
      id: 'metaai',
      name: 'Meta AI',
      hosts: ['www.meta.ai', 'meta.ai'],
      newChat: 'https://www.meta.ai/',
      color: '#0866FF',
      user: ['[data-testid="user-message"]', '[data-role="user"]'],
      assistant: ['[data-testid="assistant-message"]', '[data-role="assistant"]'],
      content: { user: [], assistant: [] },
      userPlain: true,
      streaming: ['[aria-label*="Stop" i]'],
      scroller: ['main'],
      title: ['title'],
      composer: ['div[contenteditable="true"]', 'textarea'],
      virtualizes: false
    }
  ];

  /* Generic fallback used on any matched host when the platform selectors find nothing. */
  const GENERIC = {
    user: ['[data-message-author-role="user"]', '[data-role="user"]', '[data-testid*="user-message" i]', '[class*="user-message" i]'],
    assistant: ['[data-message-author-role="assistant"]', '[data-role="assistant"]', '[data-testid*="assistant-message" i]', '[data-testid*="bot-message" i]', '[class*="assistant-message" i]']
  };

  function hostMatches(host, list) {
    host = String(host || '').toLowerCase();
    return list.some(h => host === h || host.endsWith('.' + h));
  }

  function detectPlatform(url) {
    let host = '';
    try { host = new URL(url).hostname; } catch (e) { return null; }
    return PLATFORMS.find(p => hostMatches(host, p.hosts)) || null;
  }

  function byId(id) { return PLATFORMS.find(p => p.id === id) || null; }

  function shortName(p) {
    return { copilot: 'Copilot', mistral: 'Le Chat', qwen: 'Qwen' }[p.id] || p.name;
  }

  const api = { PLATFORMS, GENERIC, detectPlatform, byId, shortName };
  root.BatonPlatforms = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
