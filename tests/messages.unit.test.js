// messages.unit.test.js — tests for all runtime.onMessage action handlers

'use strict';

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { installBrowserMock } = require('./helpers/browserMock');
const { loadBackground, sendMessage } = require('./helpers/loadBackground');

// ── getCachedState ────────────────────────────────────────────────────────────

test('getCachedState returns empty array with no cached tabs', async () => {
  const { browser } = installBrowserMock();
  loadBackground({ browser });
  await new Promise(r => setTimeout(r, 0));

  const resp = await sendMessage(browser, { action: 'getCachedState' });
  assert.ok(Array.isArray(resp.cache));
  assert.equal(resp.cache.length, 0);
});

test('getCachedState returns seeded tabs', async () => {
  const { browser } = installBrowserMock({
    local: {
      tabCache: {
        1: { url: 'https://a.com', title: 'A', screenshot: null, summary: null, lastActive: 100, discarded: false }
      }
    }
  });
  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, { action: 'getCachedState' });
  assert.equal(resp.cache.length, 1);
});

// ── getSettings / saveSettings ────────────────────────────────────────────────

test('getSettings returns default settings when none saved', async () => {
  const { browser } = installBrowserMock();
  loadBackground({ browser });
  await new Promise(r => setTimeout(r, 0));

  const resp = await sendMessage(browser, { action: 'getSettings' });
  assert.equal(typeof resp, 'object');
  assert.ok('idleMinutes' in resp, 'default settings should have idleMinutes');
  assert.ok('autoOptimize' in resp, 'default settings should have autoOptimize');
});

test('saveSettings persists to storage and getSettings reads it back', async () => {
  const { browser } = installBrowserMock();
  loadBackground({ browser });
  await new Promise(r => setTimeout(r, 0));

  const newSettings = {
    _provider: 'openai',
    apiEndpoint: 'https://api.openai.com',
    apiKey: 'sk-test',
    model: 'gpt-4o-mini',
    idleMinutes: 60,
    autoOptimize: true
  };

  const saveResp = await sendMessage(browser, { action: 'saveSettings', settings: newSettings });
  assert.equal(saveResp.success, true);

  const getResp = await sendMessage(browser, { action: 'getSettings' });
  assert.equal(getResp.idleMinutes, 60);
  assert.equal(getResp.autoOptimize, true);
  assert.equal(getResp._provider, 'openai');
});

test('saveSettings and getSettings round-trip preserves API key', async () => {
  const { browser } = installBrowserMock();
  loadBackground({ browser });
  await new Promise(r => setTimeout(r, 0));

  await sendMessage(browser, { action: 'saveSettings', settings: { apiKey: 'sk-secret-key' } });
  const resp = await sendMessage(browser, { action: 'getSettings' });
  assert.equal(resp.apiKey, 'sk-secret-key');
});

// ── wakeTab ───────────────────────────────────────────────────────────────────

test('wakeTab returns success: true', async () => {
  const { browser } = installBrowserMock({ tabs: [{ id: 5, url: 'https://x.com', discarded: true }] });
  loadBackground({ browser });
  await new Promise(r => setTimeout(r, 0));

  const resp = await sendMessage(browser, { action: 'wakeTab', tabId: 5 });
  assert.equal(resp.success, true);
});

// ── optimizeTab ───────────────────────────────────────────────────────────────

test('optimizeTab returns success: true for a known tab', async () => {
  const tab = { id: 7, url: 'https://optimize.com', title: 'Opt', windowId: 1 };
  const { browser } = installBrowserMock({
    tabs: [tab],
    local: { settings: { apiEndpoint: '', apiKey: '' } }
  });
  loadBackground({ browser });
  await new Promise(r => setTimeout(r, 0));

  await browser._fire('tabs.onUpdated', 7, { status: 'complete' }, tab);
  await new Promise(r => setTimeout(r, 0));

  const resp = await sendMessage(browser, { action: 'optimizeTab', tabId: 7 });
  assert.equal(resp.success, true);
});

// ── unknown action ────────────────────────────────────────────────────────────

test('unknown action returns undefined (handler returns nothing)', async () => {
  const { browser } = installBrowserMock();
  loadBackground({ browser });
  await new Promise(r => setTimeout(r, 0));

  const resp = await sendMessage(browser, { action: 'nonExistentAction' });
  assert.equal(resp, undefined);
});

// ── detectOllama / testOllamaModel — T-TABS-OLLAMA-1 ─────────────────────────

test('detectOllama returns { detected, models } shape even when Ollama is unreachable', async () => {
  const { browser } = installBrowserMock();
  loadBackground({ browser }); // default fetch rejects — simulates no Ollama running
  await new Promise(r => setTimeout(r, 0));

  const resp = await sendMessage(browser, { action: 'detectOllama' });
  assert.ok(resp !== undefined, 'detectOllama must call sendResponse (handler is now implemented)');
  assert.strictEqual(typeof resp.detected, 'boolean', 'resp.detected must be boolean');
  assert.ok(Array.isArray(resp.models), 'resp.models must be an array');
  assert.strictEqual(resp.detected, false, 'detected=false when fetch rejects');
  assert.strictEqual(resp.models.length, 0, 'models is empty when fetch rejects');
});

test('testOllamaModel returns { ok } shape even when Ollama is unreachable', async () => {
  const { browser } = installBrowserMock();
  loadBackground({ browser }); // default fetch rejects — simulates no Ollama running
  await new Promise(r => setTimeout(r, 0));

  const resp = await sendMessage(browser, { action: 'testOllamaModel', model: 'llama3.2' });
  assert.ok(resp !== undefined, 'testOllamaModel must call sendResponse (handler is now implemented)');
  assert.strictEqual(typeof resp.ok, 'boolean', 'resp.ok must be boolean');
  assert.strictEqual(resp.ok, false, 'ok=false when fetch rejects');
  assert.ok(typeof resp.error === 'string', 'resp.error must be a string when ok=false');
});

// ── getModelProfile / refreshOpenRouterModels — T-TABS-AR-2 ───────────────────

test('getModelProfile returns conservative profile for missing model', async () => {
  const { browser } = installBrowserMock({
    local: { settings: { _provider: 'ollama', model: '', apiEndpoint: 'http://localhost:11434' } }
  });
  loadBackground({ browser });
  await new Promise(r => setTimeout(r, 0));

  const resp = await sendMessage(browser, { action: 'getModelProfile' });
  assert.ok(resp && resp.profile, 'must return { profile }');
  // Profile objects are built inside the vm realm — compare via JSON, not deepStrictEqual
  const mods = Array.from(resp.profile.input_modalities || []);
  assert.deepEqual(mods, ['text']);
  assert.equal(!!resp.profile.native_tools, false);
});

test('getModelProfile uses message.settings override when provided', async () => {
  const { browser } = installBrowserMock({
    local: { settings: { _provider: 'ollama', model: 'llama3.2' } }
  });
  loadBackground({ browser });
  await new Promise(r => setTimeout(r, 0));

  const resp = await sendMessage(browser, {
    action: 'getModelProfile',
    settings: { _provider: 'openrouter', model: 'meta/muse-spark-1.1' }
  });
  const mods = Array.from(resp.profile.input_modalities || []);
  assert.ok(mods.includes('image'));
  assert.equal(String(resp.profile.model_id), 'meta/muse-spark-1.1');
});

test('refreshOpenRouterModels soft-fails when fetch rejects', async () => {
  const { browser } = installBrowserMock();
  loadBackground({ browser }); // default fetch rejects
  await new Promise(r => setTimeout(r, 0));

  const resp = await sendMessage(browser, { action: 'refreshOpenRouterModels' });
  assert.ok(resp !== undefined);
  // success false or success true with empty prior cache — either is fine; must not throw
  assert.ok('success' in resp);
});

test('saveSettings with openrouter provider still succeeds when models fetch fails', async () => {
  const { browser } = installBrowserMock();
  loadBackground({ browser }); // fetch rejects
  await new Promise(r => setTimeout(r, 0));

  const saveResp = await sendMessage(browser, {
    action: 'saveSettings',
    settings: {
      _provider: 'openrouter',
      apiEndpoint: 'https://openrouter.ai/api',
      apiKey: 'sk-or-test',
      model: 'qwen/qwen3-32b',
      idleMinutes: 30,
      autoOptimize: false
    }
  });
  assert.equal(saveResp.success, true);
});
