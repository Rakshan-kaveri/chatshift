# ChatShift — Transfer AI Chats & Export

*One AI out of messages? Shift the chat to the next. Local, instant, zero-cloud.*

ChatShift is a Manifest V3 Chrome extension. It does two things:

1. **Exports** an AI chat to Markdown, PDF, Notion-ready rich text, or a single **ZIP** containing the chat, its code files and its sources.
2. **Continues** the chat somewhere else. When one AI hits its usage limit, ChatShift builds a handoff prompt, opens a new chat on another AI (or another account on the same one), and fills the message box. You press Send.

Everything runs in your browser. ChatShift uses no servers, no CDNs, no remote scripts and no paid APIs.

## Two modes

**Simple** (default) gives you one decision and one button. Pick where to continue, then tap **Move chat**. ChatShift brings as much of the chat as fits comfortably (about 24k tokens):

1. the whole chat, if it fits;
2. otherwise every one of your prompts, the latest answer and the latest version of each code file, with older answers shortened;
3. for very long chats, as many recent turns as fit.

The bar under the button shows the size and what goes over. Three small buttons save a copy as Markdown, PDF or a ZIP with the code files.

**Advanced** adds the full set of controls:

- choose what to bring (as much as fits, everything, prompts + latest, or the last N turns)
- copy the prompt or copy for Notion
- toggles for saved copies
- the review tab, for picking messages, hiding private info and renaming code files

## Supported sites

ChatGPT (chatgpt.com, chat.openai.com) · Claude · Gemini · Perplexity · DeepSeek · Grok · Microsoft Copilot · Le Chat (Mistral) · Qwen Chat · Meta AI

Each site has its own list of selectors (`data-testid`, ARIA roles, semantic tags, structural hints). ChatShift combines every selector in the list rather than stopping at the first one that matches. It also scans the page for any element that labels itself as a user or assistant turn (`data-message-role`, `data-role`, `data-sender`…), so a renamed class doesn’t silently drop turns.

## Features

| Area | What it does |
|---|---|
| Popup (380 px) | A handoff lane (*ChatGPT → Claude*), the chat title, **“N messages found”**, and a tile for each AI. Dark theme by default, with a sun/moon button to switch to light. Your choices are remembered. |
| Long chats | **Load earlier messages** scrolls the chat to the top until no more turns load, then returns you to where you were. **Rescan** re-reads the page after you scroll up yourself. Duplicate turns are dropped. |
| Still generating | Shows **“Answer still generating”**. Export stays locked until you choose **Export current text**. |
| Select messages… | Opens a review tab with a checkbox, speaker and first-line preview for each message. Includes Select all, Clear, Latest answer, Last Q&A, Answers only, **Shift-click ranges**, ⧉ to select a question with its answer, and a live “4 of 18 messages selected” count. Export is disabled when nothing is selected. |
| Review & redact | Replaces emails, phone numbers and API keys/tokens, plus any custom find→replace rules, and can hide the original chat URL. Redaction changes the exported text itself, so a hidden value can’t come back when someone copies text from the PDF. |
| PDF | A real preview with **Save as PDF**, A4 or Letter, selectable text and clickable links. Headings stay with their content across page breaks, long code lines wrap, and table headers repeat on each page. The popup’s quick export opens the print dialog automatically. The review flow does not. |
| Code files | Lists every fenced code block with a proposed filename, language and preview, and lets you rename files. Download one file or **all as ZIP**. Filenames come from, in order: the name shown on the block, a `// file: x` comment, the public Java type (`public class HelloWorld` → `HelloWorld.java`), then `snippet-01.py`. Unknown languages get `.txt`. Names are sanitized and duplicates resolved. |
| Sources | Keeps citation markers and their URLs. Adds a numbered **Sources** list containing only what the selected messages cite. Repeated URLs share one number. A citation label with no URL keeps its label. ChatShift never fetches or invents a source. |
| Handoff | Three context modes: **Compact** (all your prompts, trimmed older answers, the latest answer and the latest version of each code file), **Full**, or **Recent N turns**. Shows a token estimate. You can edit the prompt before sending. The prompt is also copied to your clipboard as a fallback. |
| ZIP bundle | `conversation.md`, `conversation.html` (offline, no scripts, prints to PDF), `sources.md`, `code/…`, `handoff-prompt.txt`. |
| Safety | Every exporter renders from one internal block tree, and no HTML from the site is ever copied. All chat text and code is escaped, so preview pages make **zero external network requests**. |

## Install (load unpacked)

1. Extract the zip.
2. Open `chrome://extensions` and switch on **Developer mode** (top right).
3. Click **Load unpacked** and pick the **`ext`** folder (the one with `manifest.json`).
4. Pin ChatShift, open a chat on any supported site, and click the icon. If the chat tab was already open before you installed ChatShift, reload it once.

The icons are already in `ext/icons`. To regenerate them, open `ext/shared/logo.svg` in Chrome, take a screenshot at 128 px, and save it as 16/32/48/128 px PNGs. Any image tool works.

To publish, upload `baton-extension-v1.0.0.zip`, which has `manifest.json` at the root, to the Chrome Web Store dashboard.

## Permissions

`activeTab`, `scripting`, `storage`, `clipboardWrite`, plus host access to the supported AI sites only. Host access is needed so ChatShift can read the open chat and fill the message box in the new chat when you hand off.

## Project layout

```
ext/
  manifest.json  background.js
  shared/   platforms.js (site selectors) · extract.js (page → block tree)
            render.js (Markdown/HTML/Notion/code files/handoff) · zip.js · bridge.js · logo.svg
  content/  content.js (capture, load earlier, handoff fill)
  popup/    popup.html · popup.css · popup.js
  review/   review.html · review.css · review.js
  print/    print.html · print.css · toolbar.css · print.js
  icons/
tests/
  fixtures/  local sample pages for ChatGPT, Claude, Gemini, Perplexity
  run.js     unit + acceptance tests (jsdom) · ui-smoke.js (popup/review/print with mocked chrome.*)
  e2e-chrome.js  loads the real extension in Chrome via Playwright
```

Run the tests with `npm install jsdom@24 && node tests/run.js`. For the browser run: `npm install playwright && node tests/e2e-chrome.js` (set `CHROME_PATH` if Chrome isn’t found).

## Test results — 4 Dec 2026

**Local sample conversations.** These are saved pages that copy each site’s markup. They are not the live sites.

| Check | ChatGPT | Claude | Gemini | Perplexity |
|---|---|---|---|---|
| Turns captured in order, roles right | ✅ 4/4 | ✅ 4/4 | ✅ 2/2 | ✅ 4/4 |
| UI noise stripped (copy buttons, badges, line numbers) | ✅ | ✅ | ✅ | — |
| Code blocks with language | ✅ | ✅ | ✅ | — |
| Lists, tables, quotes, math, links | ✅ | ✅ | ✅ math | ✅ |
| Citations → numbered Sources, repeats share a number | ✅ | — | — | ✅ |
| Popup in real Chrome: badge, title, “N messages found” | ✅ | ✅ | ✅ | ✅ |

**Acceptance checks** (local samples, jsdom + real Chrome)

| Check | Result |
|---|---|
| One reply with Java, Python and C → 3 files; unzip keeps exact names and text | ✅ `HelloWorld.java`, `snippet-01.py`, `snippet-02.c`, byte-identical |
| One answer selected from a longer thread → only that answer and its sources in Markdown, PDF and clipboard | ✅ |
| Code containing `<script>`, `&` and triple backticks survives exactly and displays safely | ✅ fence lengthened to ````, no script element in preview |
| Preview makes zero external requests | ✅ (checked in Chrome) |
| Export blocked while generating; enabled after “Export current text” | ✅ |
| Export disabled when the selection is empty | ✅ |
| Redaction reaches Markdown, preview/PDF and the handoff prompt | ✅ |
| Handoff opens a new chat and fills the box without sending | ✅ (textarea composer, in Chrome) |
| Total | **27/27 automated tests + Chrome runs passing** |

**Long chats.** Signed-in ChatGPT keeps only the 2–3 turns near your scroll position on the page and loads older turns in batches when you reach the top. To read the whole chat, ChatShift scrolls to the top until no more older turns load, then jumps through the chat collecting each turn once (matched up by message id), and returns you to where you were. The popup shows a live “Reading the whole chat: N messages so far” count. The read keeps going if you close the popup, and the result is reused until the chat changes. Checked on a real signed-in chat of 72 turns (144 messages): every turn found. `tests/e2e-virtual.js` checks this against a page that behaves the same way (80/80 messages, in order, reading position kept).

**Live sites, checked 4 Dec 2026 in a real browser (signed out):**

| Site | Turns found | Content & code | Citations | Still-generating flag |
|---|---|---|---|---|
| ChatGPT (new `li[data-message-role]` layout) | ✅ 4/4 and 6/6 | ✅ | — | ✅ on while streaming, off after |
| Perplexity (new `data-message-bubble` layout) | ✅ 4/4 | ✅ timestamp removed from prompts | ✅ `data-pplx-citation-url` | — |

Both live layouts are saved as `tests/fixtures/chatgpt-2026.html` and `perplexity-2026.html`, so a future layout change shows up as a failing test. Claude and Gemini were not checked live because the browser wasn’t signed in to them.

**Still to check on live sites:** These sites change their markup often. Before each release, open a short thread, a long thread and a richly formatted thread on every site, including ChatGPT regenerated answers, Claude artifacts, Gemini equations and Perplexity citations. Then record the results here. Selectors for DeepSeek, Grok, Copilot, Le Chat, Qwen and Meta AI are best guesses until they are checked on the live sites.

| Site | Short thread | Long thread | Rich formatting | Handoff fill |
|---|---|---|---|---|
| ChatGPT | ☐ | ☐ | ☐ | ☐ |
| Claude | ☐ | ☐ | ☐ | ☐ |
| Gemini | ☐ | ☐ | ☐ | ☐ |
| Perplexity | ☐ | ☐ | ☐ | ☐ |
| DeepSeek / Grok / Copilot / Le Chat / Qwen / Meta AI | ☐ | ☐ | ☐ | ☐ |

If a site’s layout changes, update that site’s entry in `ext/shared/platforms.js`. It is usually a one-line selector fix.
