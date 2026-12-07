# Waldo Tabs

**A Firefox extension that hibernates idle tabs, summarizes them with AI, and can read or act on the page you have open.**

Built for research sessions on machines that run out of RAM. It works with a local model (Ollama or any OpenAI-compatible server) or with a cloud provider you configure. Nothing is sent anywhere unless you set that up.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/Version-0.3.14-purple)](#)

## Screenshots

Captured from a headless Firefox 160 session with the extension loaded (no AI provider configured, so the sidebar shows its empty state).

| Popup | Sidebar agent |
|-------|---------------|
| ![Waldo Tabs popup with Open Chat, Settings and Optimize All buttons](docs/screenshots/popup.png) | ![Waldo Chat sidebar with the Use this page toggle and message box](docs/screenshots/sidebar.png) |

![Waldo Tabs settings page with model presets and provider cards](docs/screenshots/settings.png)

## Status

Current version is **v0.3.14** (December 2026).

**What works today (in the local tree):**

- Hibernates inactive tabs with `browser.tabs.discard()` so they stay in the tab bar but free RAM
- Captures a screenshot and readable text before each discard
- Optional AI summaries through any OpenAI-compatible endpoint, or Ollama on your machine
- Persistent tab cache that survives service worker restarts
- Sidebar agent on the *active* tab: list page controls, read the page, click, fill, and scroll, with an approval step and a cap on actions
- Tool registry, native function-calling (with a fenced-JSON fallback), model profiles, and curated presets
- Optional `inspect_tab` and screenshot tools, filtered so text-only models never see image tools
- Providers: OpenRouter, Ollama, OpenAI-compatible APIs, and Google AI via browser OAuth

**In progress / not done:**

- Cross-tab agent work is a design note only — the agent still tracks one tab at a time
- Firefox / Zen only for now (Manifest V3). Chrome is a later milestone, not supported
- AMO (add-on store) submission is still ahead of this repo

Hibernation, screenshots, and text capture work with no AI provider. Summaries and page actions need one.

## Vision / roadmap

Waldo Tabs is meant to be a local-first tab conductor: it keeps a large research window usable on modest hardware, then lets a model help you read and act on what you already have open, under your control.

Near-term work (from the project roadmap): finish the provider and Ollama setup UI, keep the agent runtime solid, then prepare a public v1.0 and an AMO listing. Later: richer multi-tab workflows, and a longer-term alignment with Waldo's own browser plans. Those later items are not built yet.

## Installation (development)

1. Install [web-ext](https://extensionworkshop.com/documentation/develop/getting-started-with-web-ext/):

   ```bash
   npm install -g web-ext
   ```

2. Run in Firefox:

   ```bash
   web-ext run
   ```

3. Or load it yourself: open `about:debugging` → This Firefox → Load Temporary Add-on → select `manifest.json`.

Temporary installs can lose settings when the profile is wiped. A permanent install in your normal profile keeps settings.

## Configuration

Open the extension popup, click **Settings**, and set:

| Field | Description | Example |
|-------|-------------|---------|
| Endpoint / Base URL | Any OpenAI-compatible server (Ollama and Custom Endpoint cards) | `http://localhost:11434` (Ollama) |
| API Key | Bearer token (optional for local) | leave blank for Ollama |
| Model | Model ID for summaries or the agent | `llama3.2`, `gpt-4o-mini` |
| Idle threshold (min) | Minutes before auto-discard | `30` |
| Auto-optimize | Background loop that hibernates idle tabs | toggle |

**Ollama (local, no API key):** install [Ollama](https://ollama.com/download), run `ollama pull llama3.2`, and point the endpoint at `http://localhost:11434`. Waldo Tabs looks for that address by default.

**Google AI (Gemini):** use "Connect Google AI" in the provider card. This uses the browser's OAuth flow; you do not paste a key. OpenAI, Anthropic, Mistral, and OpenRouter use an API key stored only in `browser.storage.local` and sent only to the endpoint you set.

## Privacy

- Nothing leaves your machine unless you configure an external API endpoint
- API keys stay in `browser.storage.local` (your browser profile)
- OAuth tokens, when used, stay in `browser.storage.session` and are cleared when the browser closes
- No telemetry, no analytics, no third-party scripts

The extension asks for access to all sites because hibernation and page actions have to work on whatever tab you have open. It does not crawl in the background.

## FAQ

**Which browsers are supported?** Firefox and Zen Browser. Chrome/Chromium is not supported yet.

**Do I need an AI provider?** No, not for hibernation, screenshots, or text capture. Yes, for summaries and agentic page actions.

**What happens to discarded tabs after a restart?** Cached screenshots and summaries survive service worker restarts (since v0.2.0).

**How do I uninstall?** Remove it from `about:addons`. That also clears its local storage, including keys.

## License

MIT — see [LICENSE](LICENSE).

Copyright (c) 2025 Michael Wicker.
