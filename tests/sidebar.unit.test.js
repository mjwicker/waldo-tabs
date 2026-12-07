// sidebar.unit.test.js — tests for sidebar.js live settings sync (2026-07-02 regression)
//
// Bug: the sidebar's provider chip ("No AI" / "OpenRouter" / etc.) was only ever read once,
// at panel init. Settings live in a separate extension page (options.html) — a sidebar panel
// left open across a Settings change kept showing a stale "No AI provider configured" state
// even after the user connected a working provider elsewhere, with no way to know a real
// response actually came from the configured model.

'use strict';

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const vm       = require('node:vm');
const fs       = require('node:fs');
const path     = require('node:path');
const { installBrowserMock } = require('./helpers/browserMock');

let jsdom;
try {
  jsdom = require('jsdom');
} catch {
  jsdom = null;
}

if (jsdom) {
  const { JSDOM } = jsdom;

  function makeSidebarDOM() {
    const htmlPath = path.join(__dirname, '..', 'sidebar.html');
    const htmlSrc = fs.readFileSync(htmlPath, 'utf8');
    return new JSDOM(htmlSrc, { url: 'moz-extension://fake-id/sidebar.html' });
  }

  // Wraps installBrowserMock's real storage + onChanged plumbing with a 'getSettings'
  // responder that mirrors what background.js's real handler returns (the settings
  // object directly, not wrapped) — see background.js's `message.action === 'getSettings'`.
  function makeSidebarBrowserMock(initialSettings = {}) {
    const { browser } = installBrowserMock({ local: { settings: initialSettings } });
    browser.runtime.sendMessage = async (msg) => {
      if (msg.action === 'getSettings') {
        const stored = await browser.storage.local.get('settings');
        return stored.settings || {};
      }
      return {};
    };
    return browser;
  }

  function loadSidebarInDOM(dom, browserMock) {
    const window = dom.window;
    window.browser = browserMock;
    const scriptPath = path.join(__dirname, '..', 'sidebar.js');
    const scriptSrc = fs.readFileSync(scriptPath, 'utf8');
    vm.runInContext(scriptSrc, vm.createContext(window));
  }

  test('sidebar provider chip starts on "No AI" when no provider is configured', async () => {
    const dom = makeSidebarDOM();
    const browserMock = makeSidebarBrowserMock({});
    loadSidebarInDOM(dom, browserMock);
    await new Promise(resolve => setTimeout(resolve, 0));

    const chip = dom.window.document.getElementById('providerChip');
    assert.equal(chip.textContent, 'No AI');
  });

  test('sidebar provider chip updates live when settings change in another extension page', async () => {
    const dom = makeSidebarDOM();
    const browserMock = makeSidebarBrowserMock({}); // starts unconfigured, sidebar left open
    loadSidebarInDOM(dom, browserMock);
    await new Promise(resolve => setTimeout(resolve, 0));

    const chip = dom.window.document.getElementById('providerChip');
    assert.equal(chip.textContent, 'No AI', 'sanity: starts unconfigured');

    // Simulate options.js's selectProvider()/saveBehaviour() — both go through
    // background.js's 'saveSettings' handler, which calls browser.storage.local.set({settings}).
    await browserMock.storage.local.set({
      settings: { _provider: 'openrouter', apiEndpoint: 'https://openrouter.ai/api', apiKey: 'sk-or-test' }
    });

    assert.equal(chip.textContent, 'OpenRouter', 'chip should update live without reopening the sidebar');
    assert.ok(chip.className.includes('connected'), 'chip should carry the connected style');
  });

  // ─── T-TABS-AR-4: native tool calls first, fenced JSON fallback ─────────────
  // background.js parses OpenAI-compat choices[0].message.tool_calls[] into
  // { toolCall, toolCalls }; the sidebar must prefer that over a ```json fence and
  // still run the fence when a provider (Ollama, text-only) has no native tool_calls.
  // Act tools (click, fill) keep the T-TABS-AR-6 Allow/Skip card on both paths.

  // Loads registry.js + result_bus.js before sidebar.js, the same order sidebar.html uses.
  function loadSidebarWithToolsInDOM(dom, browserMock) {
    const window = dom.window;
    window.browser = browserMock;
    const ctx = vm.createContext(window);
    for (const rel of ['lib/tools/registry.js', 'lib/tools/result_bus.js', 'sidebar.js']) {
      const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
      vm.runInContext(src, ctx);
    }
  }

  // Background stub: replays `chatReplies` in order for action 'chat', records every
  // chat request and pageAction call so a test can assert what the sidebar sent.
  function makeToolLoopBrowserMock(chatReplies) {
    const browser = makeSidebarBrowserMock({});
    const chatRequests = [];
    const pageActions = [];
    const replies = chatReplies.slice();
    browser.runtime.sendMessage = async (msg) => {
      if (msg.action === 'getSettings') return {};
      if (msg.action === 'chat') {
        chatRequests.push(msg);
        return replies.length ? replies.shift() : { content: 'done' };
      }
      if (msg.action === 'pageAction') {
        pageActions.push({ tool: msg.tool, args: msg.args });
        return { ok: true, tool: msg.tool, text: 'observed page text' };
      }
      return {};
    };
    return { browser, chatRequests, pageActions };
  }

  async function waitFor(predicate, label) {
    for (let i = 0; i < 200; i++) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail(`timed out waiting for: ${label}`);
  }

  async function runTurn(dom, text) {
    dom.window.document.getElementById('chatInput').value = text;
    return dom.window.sendMessage();
  }

  test('resolveToolCallFromChatResponse prefers the native toolCall over a fenced JSON block', () => {
    const dom = makeSidebarDOM();
    loadSidebarInDOM(dom, makeSidebarBrowserMock({}));
    const call = dom.window.resolveToolCallFromChatResponse({
      content: 'Reading.\n```json\n{"tool": "click", "args": {"index": 9}}\n```',
      toolCall: { tool: 'read_content', args: {} },
      toolCalls: [{ tool: 'read_content', args: {} }],
    });
    assert.equal(call.tool, 'read_content');
    assert.equal(call.source, 'native');
  });

  test('resolveToolCallFromChatResponse skips a malformed first native entry', () => {
    const dom = makeSidebarDOM();
    loadSidebarInDOM(dom, makeSidebarBrowserMock({}));
    const call = dom.window.resolveToolCallFromChatResponse({
      content: '',
      toolCall: null,
      toolCalls: [{ tool: '' }, { tool: 'list_interactive', args: {} }],
    });
    assert.equal(call.tool, 'list_interactive');
    assert.equal(call.source, 'native');
  });

  test('resolveToolCallFromChatResponse parses a raw OpenAI tool_calls[] message', () => {
    const dom = makeSidebarDOM();
    loadSidebarWithToolsInDOM(dom, makeSidebarBrowserMock({}));
    const call = dom.window.resolveToolCallFromChatResponse({
      content: null,
      message: {
        tool_calls: [
          { id: 'call_7', type: 'function', function: { name: 'click', arguments: '{"index": 4}' } },
        ],
      },
    });
    assert.equal(call.tool, 'click');
    assert.equal(call.args.index, 4);
    assert.equal(call.id, 'call_7');
    assert.equal(call.source, 'native');
  });

  test('resolveToolCallFromChatResponse falls back to fenced JSON when there are no native tool_calls', () => {
    const dom = makeSidebarDOM();
    loadSidebarWithToolsInDOM(dom, makeSidebarBrowserMock({}));
    const resolve = dom.window.resolveToolCallFromChatResponse;
    const fenced = resolve({
      content: 'Let me look.\n```json\n{"tool": "read_content", "args": {}}\n```',
      toolCall: null,
      toolCalls: [],
    });
    assert.equal(fenced.tool, 'read_content');
    assert.equal(fenced.source, 'fence');
    assert.equal(resolve({ content: 'Just an answer.', toolCalls: [] }), null);
    assert.equal(resolve({ content: '```json\n{not json}\n```', toolCalls: [] }), null);
  });

  test('native read tool call from a tool_choice turn runs without an approval card', async () => {
    const dom = makeSidebarDOM();
    const { browser, chatRequests, pageActions } = makeToolLoopBrowserMock([
      { content: '', toolCall: { tool: 'read_content', args: {} }, toolCalls: [{ tool: 'read_content', args: {} }] },
      { content: 'The page is about tests.' },
    ]);
    loadSidebarWithToolsInDOM(dom, browser);
    await new Promise((resolve) => setTimeout(resolve, 0));

    await runTurn(dom, 'hello there');

    assert.equal(chatRequests[0].tool_choice, 'auto', 'sidebar forwards tool_choice to background');
    assert.deepEqual(pageActions, [{ tool: 'read_content', args: {} }]);
    assert.equal(dom.window.document.querySelector('.approval-card'), null);
    assert.equal(chatRequests.length, 2, 'observation goes back to the model for a second turn');
  });

  test('native click tool call waits on the approval card and does not run when skipped', async () => {
    const dom = makeSidebarDOM();
    const { browser, pageActions } = makeToolLoopBrowserMock([
      { content: '', toolCall: { tool: 'click', args: { index: 2 } }, toolCalls: [{ tool: 'click', args: { index: 2 } }] },
    ]);
    loadSidebarWithToolsInDOM(dom, browser);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const turn = runTurn(dom, 'hello there');
    const doc = dom.window.document;
    await waitFor(() => doc.querySelector('.approval-card'), 'approval card for native click');
    assert.deepEqual(pageActions, [], 'click must not run before the user answers the card');

    doc.querySelector('.deny-btn').click();
    await turn;
    assert.deepEqual(pageActions, [], 'skipped click never reaches pageAction');
  });

  test('native click tool call runs with its args after Allow', async () => {
    const dom = makeSidebarDOM();
    const { browser, pageActions } = makeToolLoopBrowserMock([
      { content: '', toolCall: { tool: 'click', args: { index: 2 } }, toolCalls: [{ tool: 'click', args: { index: 2 } }] },
      { content: 'Clicked it.' },
    ]);
    loadSidebarWithToolsInDOM(dom, browser);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const turn = runTurn(dom, 'hello there');
    const doc = dom.window.document;
    await waitFor(() => doc.querySelector('.approval-card'), 'approval card for native click');
    doc.querySelector('.approve-btn').click();
    await turn;
    assert.deepEqual(pageActions, [{ tool: 'click', args: { index: 2 } }]);
  });

  test('fenced JSON tool call still runs when the provider returns no native tool_calls', async () => {
    const dom = makeSidebarDOM();
    const { browser, pageActions } = makeToolLoopBrowserMock([
      { content: 'Checking.\n```json\n{"tool": "list_interactive", "args": {}}\n```', toolCall: null, toolCalls: [] },
      { content: 'There are two buttons.' },
    ]);
    loadSidebarWithToolsInDOM(dom, browser);
    await new Promise((resolve) => setTimeout(resolve, 0));

    await runTurn(dom, 'hello there');
    assert.deepEqual(pageActions, [{ tool: 'list_interactive', args: {} }]);
  });

  test('sidebar provider chip ignores unrelated storage changes (e.g. tabCache updates)', async () => {
    const dom = makeSidebarDOM();
    const browserMock = makeSidebarBrowserMock({
      _provider: 'openrouter', apiEndpoint: 'https://openrouter.ai/api', apiKey: 'sk-or-test'
    });
    loadSidebarInDOM(dom, browserMock);
    await new Promise(resolve => setTimeout(resolve, 0));

    const chip = dom.window.document.getElementById('providerChip');
    assert.equal(chip.textContent, 'OpenRouter', 'sanity: starts configured');

    await browserMock.storage.local.set({ tabCache: { 1: { title: 'unrelated' } } });

    assert.equal(chip.textContent, 'OpenRouter', 'unrelated storage keys should not touch the chip');
  });

} else {
  test('sidebar page tests skipped — install jsdom: npm install --save-dev jsdom', () => {
    assert.ok(true, 'skipped: jsdom not installed');
  });
}
