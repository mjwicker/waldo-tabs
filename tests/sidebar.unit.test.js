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

  // sendToBackground retries once on the MV3 service-worker wake race (2026-09-05):
  // "Could not establish connection. Receiving end does not exist." fires when a
  // message lands the instant the background worker is respawning — transient by
  // nature, since the sendMessage call itself is what wakes the worker back up.

  test('sendToBackground retries once and succeeds after a transient connection error', async () => {
    const dom = makeSidebarDOM();
    const browserMock = makeSidebarBrowserMock({});
    const baseSendMessage = browserMock.runtime.sendMessage;
    let pingCalls = 0;
    browserMock.runtime.sendMessage = async (msg) => {
      if (msg.action !== 'ping') return baseSendMessage(msg);
      pingCalls += 1;
      if (pingCalls === 1) {
        throw new Error('Could not establish connection. Receiving end does not exist.');
      }
      return { ok: true, msg };
    };
    loadSidebarInDOM(dom, browserMock);
    await new Promise((resolve) => setTimeout(resolve, 0)); // let init-time sendMessage calls settle

    const result = await dom.window.sendToBackground({ action: 'ping' });

    assert.equal(pingCalls, 2, 'should retry exactly once');
    assert.deepEqual(result, { ok: true, msg: { action: 'ping' } });
  });

  test('sendToBackground does not retry non-connection errors', async () => {
    const dom = makeSidebarDOM();
    const browserMock = makeSidebarBrowserMock({});
    const baseSendMessage = browserMock.runtime.sendMessage;
    let pingCalls = 0;
    browserMock.runtime.sendMessage = async (msg) => {
      if (msg.action !== 'ping') return baseSendMessage(msg);
      pingCalls += 1;
      throw new Error('boom');
    };
    loadSidebarInDOM(dom, browserMock);
    await new Promise((resolve) => setTimeout(resolve, 0));

    await assert.rejects(
      () => dom.window.sendToBackground({ action: 'ping' }),
      /boom/
    );
    assert.equal(pingCalls, 1, 'unrelated errors should not trigger a retry');
  });

  // checkRepeatGuard: identical tool+args back-to-back is "stuck," distinct calls
  // are normal long-task progress and must never be penalized (2026-09-06, replacing
  // the flat 8-action-per-turn cap that cut off legitimate multi-step recovery work).

  test('checkRepeatGuard treats distinct calls as ok no matter how many', () => {
    const dom = makeSidebarDOM();
    loadSidebarInDOM(dom, makeSidebarBrowserMock({}));
    const { checkRepeatGuard } = dom.window;

    let last = null;
    let count = 0;
    const calls = [
      { tool: 'list_interactive', args: {} },
      { tool: 'click', args: { index: 3 } },
      { tool: 'click', args: { index: 5 } },
      { tool: 'read_content', args: {} },
      { tool: 'click', args: { index: 5 } }, // same tool, different position in sequence — not a repeat
    ];
    for (const call of calls) {
      const guard = checkRepeatGuard(call, last, count);
      assert.equal(guard.status, 'ok', `expected ok for ${JSON.stringify(call)}`);
      last = guard.signature;
      count = guard.repeatCount;
    }
  });

  test('checkRepeatGuard hooks on the 3rd identical call, stops on the 4th', () => {
    const dom = makeSidebarDOM();
    loadSidebarInDOM(dom, makeSidebarBrowserMock({}));
    const { checkRepeatGuard } = dom.window;

    const stuckCall = { tool: 'click', args: { index: 4 } };
    let last = null;
    let count = 0;

    let guard = checkRepeatGuard(stuckCall, last, count);
    assert.equal(guard.status, 'ok', '1st attempt is fine');
    last = guard.signature; count = guard.repeatCount;

    guard = checkRepeatGuard(stuckCall, last, count);
    assert.equal(guard.status, 'ok', '2nd identical attempt still fine');
    last = guard.signature; count = guard.repeatCount;

    guard = checkRepeatGuard(stuckCall, last, count);
    assert.equal(guard.status, 'hook', '3rd identical attempt triggers the corrective hook');
    last = guard.signature; count = guard.repeatCount;

    guard = checkRepeatGuard(stuckCall, last, count);
    assert.equal(guard.status, 'stop', '4th identical attempt (repeating even after the hook) stops the turn');
  });

  test('checkRepeatGuard resets the streak once the model tries something different', () => {
    const dom = makeSidebarDOM();
    loadSidebarInDOM(dom, makeSidebarBrowserMock({}));
    const { checkRepeatGuard } = dom.window;

    const stuckCall = { tool: 'click', args: { index: 4 } };
    let g1 = checkRepeatGuard(stuckCall, null, 0);
    let g2 = checkRepeatGuard(stuckCall, g1.signature, g1.repeatCount);
    assert.equal(g2.repeatCount, 2);

    // Model tries a different action — streak must reset, not keep climbing.
    const differentCall = { tool: 'list_interactive', args: {} };
    const g3 = checkRepeatGuard(differentCall, g2.signature, g2.repeatCount);
    assert.equal(g3.status, 'ok');
    assert.equal(g3.repeatCount, 1, 'a distinct call resets the repeat streak to 1');
  });

} else {
  test('sidebar page tests skipped — install jsdom: npm install --save-dev jsdom', () => {
    assert.ok(true, 'skipped: jsdom not installed');
  });
}
