// tests/helpers/loadBackground.js — loads background.js into a vm context
//
// background.js is a non-module script, so we use vm.runInNewContext to inject
// a fake `browser` global and other dependencies.
//
// Usage:
//   const { loadBackground, sendMessage } = require('./loadBackground');
//   const { browser } = installBrowserMock({ ... });
//   const ctx = loadBackground({ browser, fetch: mockFetch });
//   await ctx.loadTabCache();                     // call functions directly
//   const resp = await sendMessage(browser, msg); // use message router

'use strict';

const vm   = require('node:vm');
const fs   = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const OBS_PATH = path.join(ROOT, 'lib', 'observability.js');
const PRESETS_PATH = path.join(ROOT, 'lib', 'model_presets.js');
const REGISTRY_PATH = path.join(ROOT, 'lib', 'tools', 'registry.js');
const CATALOG_PATH = path.join(ROOT, 'lib', 'tools', 'catalog.js');
const PROFILE_PATH = path.join(ROOT, 'lib', 'model_profile.js');
const BG_PATH = path.join(ROOT, 'background.js');

function loadBackground({ browser, fetch: mockFetch } = {}) {
  const obsSrc = fs.readFileSync(OBS_PATH, 'utf8');
  const presetsSrc = fs.readFileSync(PRESETS_PATH, 'utf8');
  const registrySrc = fs.readFileSync(REGISTRY_PATH, 'utf8');
  const catalogSrc = fs.readFileSync(CATALOG_PATH, 'utf8');
  const profileSrc = fs.readFileSync(PROFILE_PATH, 'utf8');
  const src = fs.readFileSync(BG_PATH, 'utf8');

  // Capture any setInterval calls so tests can trigger them manually
  const intervals = [];
  const mockSetInterval = (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; };
  const mockClearInterval = () => {};

  // Mirror extension load order:
  // observability → model_presets → registry → catalog → model_profile → background
  const ctx = {
    browser,
    fetch: mockFetch || (() => Promise.reject(new Error('fetch not mocked — seed via loadBackground({ fetch })'))),
    console,
    setInterval:   mockSetInterval,
    clearInterval: mockClearInterval,
    setTimeout,
    clearTimeout,
    Promise,
    URL,
    URLSearchParams,
    // lib scripts use CommonJS guards; stub so browser path wins
    module: undefined,
    _intervals: intervals
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);

  vm.runInContext(obsSrc, ctx);
  vm.runInContext(presetsSrc, ctx);
  vm.runInContext(registrySrc, ctx);
  vm.runInContext(catalogSrc, ctx);
  vm.runInContext(profileSrc, ctx);
  vm.runInContext(src, ctx);

  // background.js calls loadTabCache() at the bottom.
  // It's async; flush microtasks so storage is read before tests run.
  ctx._ready = new Promise(resolve => setTimeout(resolve, 0));

  return ctx;
}

// Helper: invoke the registered onMessage handler and await the response.
async function sendMessage(browser, msg) {
  const handler = browser.runtime.onMessage._listeners[0];
  if (!handler) throw new Error('No onMessage listener registered — did loadBackground run?');

  let settled = false;
  let sendResponseValue;
  const sendResponse = (r) => { settled = true; sendResponseValue = r; };

  const ret = handler(msg, {}, sendResponse);

  if (ret && typeof ret.then === 'function') {
    const resolved = await ret;
    return resolved !== undefined ? resolved : (settled ? sendResponseValue : undefined);
  }
  return settled ? sendResponseValue : undefined;
}

module.exports = { loadBackground, sendMessage };
