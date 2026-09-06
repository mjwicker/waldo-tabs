// chat.unit.test.js — tests for chat, getPageContext, and pageAction handlers
// Uses the same browserMock + loadBackground helpers as the existing suite.
//
// NOTE: scripting.executeScript mock returns { result: seed.extractedText } for all
// calls. To control what getPageContext / pageAction return, seed extractedText with
// the desired value (string for getPageContext, object for pageAction).
'use strict';

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { installBrowserMock } = require('./helpers/browserMock');
const { loadBackground, sendMessage } = require('./helpers/loadBackground');

// ─── helpers ──────────────────────────────────────────────────────────────────

function makeJsonResponse(body, ok = true) {
  return {
    ok,
    status: ok ? 200 : 400,
    statusText: ok ? 'OK' : 'Bad Request',
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

function makeFetch(responses = {}, capture = null) {
  return async (url, init) => {
    if (capture) {
      let body = null;
      try {
        body = init && init.body ? JSON.parse(init.body) : null;
      } catch (_) {
        body = init && init.body;
      }
      capture.push({ url, init, body });
    }
    for (const [pattern, handler] of Object.entries(responses)) {
      if (url.includes(pattern)) {
        return typeof handler === 'function' ? handler(url, init) : handler;
      }
    }
    throw new Error(`Unmocked fetch: ${url}`);
  };
}

/** deepEqual fails across vm realms (different Object.prototype); JSON-clone first. */
function plain(v) {
  return JSON.parse(JSON.stringify(v));
}

// ─── chat handler ─────────────────────────────────────────────────────────────

test('chat returns model content on success (OpenRouter path)', async () => {
  const { browser } = installBrowserMock({
    local: {
      settings: {
        _provider: 'openrouter',
        apiEndpoint: 'https://openrouter.ai/api',
        apiKey: 'sk-or-test',
        model: 'llama-3-8b'
      }
    }
  });

  const mockFetch = makeFetch({
    '/v1/chat/completions': makeJsonResponse({
      choices: [{ message: { content: 'Hello from the model.' } }]
    })
  });

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'chat',
    messages: [{ role: 'user', content: 'Hello' }]
  });

  assert.equal(resp.content, 'Hello from the model.');
  assert.equal(resp.error, undefined);
});

test('chat retries once and succeeds when the first completion is empty', async () => {
  const { browser } = installBrowserMock({
    local: {
      settings: {
        _provider: 'openrouter',
        apiEndpoint: 'https://openrouter.ai/api',
        apiKey: 'sk-or-test',
        model: 'z-ai/glm-5.3-flash'
      }
    }
  });

  let calls = 0;
  const mockFetch = makeFetch({
    '/v1/chat/completions': () => {
      calls += 1;
      if (calls === 1) {
        // Empty completion — no content, no tool call (observed GLM Flash quirk).
        return makeJsonResponse({ choices: [{ message: {} }] });
      }
      return makeJsonResponse({ choices: [{ message: { content: 'Second try worked.' } }] });
    }
  });

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'chat',
    messages: [{ role: 'user', content: 'hello?' }]
  });

  assert.equal(calls, 2, 'should retry exactly once');
  assert.equal(resp.content, 'Second try worked.');
  assert.equal(resp.error, undefined);
});

test('chat surfaces Empty response from model when both attempts come back empty', async () => {
  const { browser } = installBrowserMock({
    local: {
      settings: {
        _provider: 'openrouter',
        apiEndpoint: 'https://openrouter.ai/api',
        apiKey: 'sk-or-test',
        model: 'z-ai/glm-5.3-flash'
      }
    }
  });

  let calls = 0;
  const mockFetch = makeFetch({
    '/v1/chat/completions': () => {
      calls += 1;
      return makeJsonResponse({ choices: [{ message: {} }] });
    }
  });

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'chat',
    messages: [{ role: 'user', content: 'hello?' }]
  });

  assert.equal(calls, 2, 'should have retried once before giving up');
  assert.equal(resp.error, 'Empty response from model');
});

// 2026-09-06: API_FAIL was documented in OBSERVABILITY.md but never actually
// emitted anywhere — a chat/tool failure left zero trace in console or in the
// waldoTabsEvents storage ring, so "what happened" was unanswerable after the fact.

test('chat failure emits an API_FAIL event with provider/model context', async () => {
  const { browser } = installBrowserMock({
    local: {
      settings: {
        _provider: 'openrouter',
        apiEndpoint: 'https://openrouter.ai/api',
        apiKey: 'sk-or-test',
        model: 'z-ai/glm-5.3-flash'
      }
    }
  });

  const mockFetch = makeFetch({
    '/v1/chat/completions': () => { throw new Error('boom'); }
  });

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  await sendMessage(browser, {
    action: 'chat',
    messages: [{ role: 'user', content: 'hello?' }]
  });

  const stored = await browser.storage.local.get('waldoTabsEvents');
  const events = stored.waldoTabsEvents || [];
  const apiFail = events.find((e) => e.event_code === 'API_FAIL' && e.job === 'chat');
  assert.ok(apiFail, 'should have logged an API_FAIL event for the chat failure');
  assert.equal(apiFail.provider, 'openrouter');
  assert.equal(apiFail.model, 'z-ai/glm-5.3-flash');
  assert.match(apiFail.message, /boom/);
});

test('chat returns error when API fetch throws a network error', async () => {
  const { browser } = installBrowserMock({
    local: {
      settings: {
        _provider: 'openrouter',
        apiEndpoint: 'https://openrouter.ai/api',
        apiKey: 'sk-or-test',
        model: 'llama-3-8b'
      }
    }
  });

  const mockFetch = makeFetch({
    '/v1/chat/completions': async () => { throw new Error('Network down'); }
  });

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'chat',
    messages: [{ role: 'user', content: 'Hello' }]
  });

  assert.ok(resp.error, 'response should have an error field');
  assert.ok(resp.error.includes('Network down'), `unexpected error: ${resp.error}`);
});

test('chat returns "No AI provider" error when no apiEndpoint is set', async () => {
  // Default settings have apiEndpoint: '' → callWithSavedSettings throws immediately
  const { browser } = installBrowserMock();

  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'chat',
    messages: [{ role: 'user', content: 'Hello' }]
  });

  assert.ok(resp.error, 'response should have an error field');
  assert.ok(
    resp.error.includes('No AI provider'),
    `expected "No AI provider" in error, got: ${resp.error}`
  );
});

test('chat returns error when API returns non-ok status', async () => {
  const { browser } = installBrowserMock({
    local: {
      settings: {
        _provider: 'openai',
        apiEndpoint: 'https://api.openai.com',
        apiKey: 'sk-test',
        model: 'gpt-4o-mini'
      }
    }
  });

  const mockFetch = makeFetch({
    '/v1/chat/completions': makeJsonResponse({ error: 'Unauthorized' }, false)
  });

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'chat',
    messages: [{ role: 'user', content: 'Hello' }]
  });

  assert.ok(resp.error, 'should return error on non-ok API status');
});

// ─── T-TABS-AR-4: native function-calling + fence fallback ────────────────────

test('chat with native_tools: completion tool_calls → toolCall { tool, args }', async () => {
  const capture = [];
  const { browser } = installBrowserMock({
    local: {
      settings: {
        _provider: 'openai',
        apiEndpoint: 'https://api.openai.com',
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
      },
    },
  });

  const mockFetch = makeFetch(
    {
      '/v1/chat/completions': makeJsonResponse({
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: {
                    name: 'list_interactive',
                    arguments: '{}',
                  },
                },
              ],
            },
          },
        ],
      }),
    },
    capture
  );

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'chat',
    messages: [{ role: 'user', content: 'What can I click?' }],
  });

  assert.equal(resp.error, undefined, `unexpected error: ${resp.error}`);
  assert.ok(resp.toolCall, 'should return toolCall from native tool_calls');
  assert.equal(resp.toolCall.tool, 'list_interactive');
  assert.deepEqual(plain(resp.toolCall.args), {});
  assert.ok(Array.isArray(resp.toolCalls));
  assert.equal(resp.toolCalls.length, 1);
  assert.equal(resp.toolCalls[0].id, 'call_1');

  // Request body must include tools + tool_choice
  assert.ok(capture.length >= 1, 'fetch should have been called');
  const body = capture[0].body;
  assert.ok(Array.isArray(body.tools) && body.tools.length > 0, 'tools[] in request');
  assert.equal(body.tool_choice, 'auto');
  assert.equal(body.tools[0].type, 'function');
  assert.ok(body.tools.some((t) => t.function && t.function.name === 'click'));
});

test('chat with native_tools: tool_calls with JSON args (click) parses args', async () => {
  const { browser } = installBrowserMock({
    local: {
      settings: {
        _provider: 'openrouter',
        apiEndpoint: 'https://openrouter.ai/api',
        apiKey: 'sk-or-test',
        model: 'openai/gpt-4o-mini',
        native_tools: true,
      },
    },
  });

  const mockFetch = makeFetch({
    '/v1/chat/completions': makeJsonResponse({
      choices: [
        {
          message: {
            content: 'Clicking submit.',
            tool_calls: [
              {
                id: 'call_click',
                type: 'function',
                function: {
                  name: 'click',
                  arguments: '{"index": 2}',
                },
              },
            ],
          },
        },
      ],
    }),
  });

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'chat',
    messages: [{ role: 'user', content: 'Click the third thing' }],
  });

  assert.equal(resp.toolCall.tool, 'click');
  assert.deepEqual(plain(resp.toolCall.args), { index: 2 });
  assert.equal(resp.content, 'Clicking submit.');
});

test('chat with tool_choice required passes through when native_tools', async () => {
  const capture = [];
  const { browser } = installBrowserMock({
    local: {
      settings: {
        _provider: 'openai',
        apiEndpoint: 'https://api.openai.com',
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
      },
    },
  });

  const mockFetch = makeFetch(
    {
      '/v1/chat/completions': makeJsonResponse({
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'c1',
                  type: 'function',
                  function: { name: 'read_content', arguments: '{}' },
                },
              ],
            },
          },
        ],
      }),
    },
    capture
  );

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'chat',
    messages: [{ role: 'user', content: 'Read the page' }],
    tool_choice: 'required',
  });

  assert.equal(resp.toolCall.tool, 'read_content');
  assert.equal(capture[0].body.tool_choice, 'required');
});

test('chat fence-only response still returns content (Ollama / no tool_calls)', async () => {
  // native_tools false → no tools in body; model may still emit fenced JSON in content
  const capture = [];
  const fenced =
    'I will list elements.\n```json\n{"tool": "list_interactive"}\n```';

  const { browser } = installBrowserMock({
    local: {
      settings: {
        _provider: 'ollama',
        apiEndpoint: 'http://localhost:11434',
        apiKey: '',
        model: 'llama3.2',
      },
    },
  });

  const mockFetch = makeFetch(
    {
      '/v1/chat/completions': makeJsonResponse({
        choices: [{ message: { content: fenced } }],
      }),
    },
    capture
  );

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'chat',
    messages: [{ role: 'user', content: 'List buttons' }],
  });

  assert.equal(resp.error, undefined);
  assert.equal(resp.content, fenced);
  assert.equal(resp.toolCall, null);
  assert.equal(Array.isArray(resp.toolCalls) && resp.toolCalls.length, 0);

  // Sidebar fence parser still extracts the tool (pure registry helper)
  const { extractFencedToolCall } = require('../lib/tools/registry.js');
  const parsed = extractFencedToolCall(resp.content);
  assert.ok(parsed);
  assert.equal(parsed.tool, 'list_interactive');

  // Request must NOT include tools when native_tools is false
  assert.ok(capture[0].body);
  assert.equal(capture[0].body.tools, undefined, 'tools must be omitted for Ollama');
  assert.equal(capture[0].body.tool_choice, undefined);
});

test('native_tools false skips tools in request body (explicit override)', async () => {
  const capture = [];
  const { browser } = installBrowserMock({
    local: {
      settings: {
        _provider: 'openai',
        apiEndpoint: 'https://api.openai.com',
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
        native_tools: false, // force off even though openai heuristic is true
      },
    },
  });

  const mockFetch = makeFetch(
    {
      '/v1/chat/completions': makeJsonResponse({
        choices: [{ message: { content: 'Hello plain.' } }],
      }),
    },
    capture
  );

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'chat',
    messages: [{ role: 'user', content: 'Hi' }],
  });

  assert.equal(resp.content, 'Hello plain.');
  assert.equal(capture[0].body.tools, undefined);
  assert.equal(capture[0].body.tool_choice, undefined);
});

test('parseNativeToolCalls pure helper maps OpenAI shape', async () => {
  const ctx = loadBackground({
    browser: installBrowserMock().browser,
    fetch: makeFetch({}),
  });
  await ctx._ready;

  const parsed = ctx.parseNativeToolCalls({
    tool_calls: [
      {
        id: 'x',
        function: { name: 'fill', arguments: '{"index":1,"value":"hi"}' },
      },
    ],
  });
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].tool, 'fill');
  assert.deepEqual(plain(parsed[0].args), { index: 1, value: 'hi' });
  assert.equal(parsed[0].id, 'x');
});

// ─── getPageContext handler ───────────────────────────────────────────────────

test('getPageContext returns title, url, content from active tab', async () => {
  // Tab must have active: true so tabs.query({ active: true }) returns it
  const { browser } = installBrowserMock({
    tabs: [{ id: 42, title: 'Test Page', url: 'https://example.com', active: true }],
    extractedText: 'Page body text here.'
  });

  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, { action: 'getPageContext' });

  assert.equal(resp.title,   'Test Page');
  assert.equal(resp.url,     'https://example.com');
  assert.equal(resp.content, 'Page body text here.');
  assert.equal(resp.error,   undefined);
});

test('getPageContext returns error when no active tab exists', async () => {
  // Empty tab list → query returns [] → tab is undefined → error path
  const { browser } = installBrowserMock({ tabs: [] });

  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, { action: 'getPageContext' });

  assert.ok(resp.error, 'should return error when no active tab');
});

test('getPageContext content is empty string when page has no text', async () => {
  const { browser } = installBrowserMock({
    tabs: [{ id: 1, title: 'Empty', url: 'https://empty.com', active: true }],
    extractedText: ''
  });

  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, { action: 'getPageContext' });

  assert.equal(resp.title,   'Empty');
  assert.equal(resp.content, '');
});

// ─── pageAction handler ───────────────────────────────────────────────────────

test('pageAction returns observation object from content script', async () => {
  // scripting.executeScript returns seed.extractedText as result[0].result
  // So seed extractedText with the object that _waldoTabsAction returns
  const actionResult = { ok: true, observation: 'Clicked [0]: Submit' };

  const { browser } = installBrowserMock({
    tabs: [{ id: 7, title: 'Page', url: 'https://example.com', active: true }],
    extractedText: actionResult
  });

  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'pageAction',
    tool:   'click',
    args:   { index: 0 }
  });

  assert.equal(resp.ok,          true);
  assert.equal(resp.observation, 'Clicked [0]: Submit');
});

test('pageAction returns list_interactive observation', async () => {
  const actionResult = {
    ok: true,
    observation: 'Interactive elements (use index to act):\n[0] button — Submit\n[1] a — Home'
  };

  const { browser } = installBrowserMock({
    tabs: [{ id: 8, title: 'Page', url: 'https://example.com', active: true }],
    extractedText: actionResult
  });

  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'pageAction',
    tool:   'list_interactive',
    args:   {}
  });

  assert.ok(resp.ok,          'ok should be true');
  assert.ok(resp.observation.includes('[0] button'), `got: ${resp.observation}`);
});

test('pageAction returns error when no active tab exists', async () => {
  const { browser } = installBrowserMock({ tabs: [] });

  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'pageAction',
    tool:   'click',
    args:   { index: 0 }
  });

  assert.ok(resp.error, 'should return error when no active tab');
});

test('pageAction unknown tool returns structured unknown_tool error', async () => {
  const { browser } = installBrowserMock({
    tabs: [{ id: 9, title: 'Page', url: 'https://example.com', active: true }],
  });

  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'pageAction',
    tool:   'hack_the_planet',
    args:   {},
  });

  assert.equal(resp.error, 'unknown_tool');
  assert.equal(resp.tool, 'hack_the_planet');
});

// ─── T-TABS-INSPECT-1: inspect_tab alias pageAction contract ──────────────────

test('pageAction inspect_tab resolves via registry and returns content-script observation', async () => {
  const actionResult = {
    ok: true,
    observation: 'Page: Example Domain — https://example.com/\n\nExample Domain body text.',
    title: 'Example Domain',
    url: 'https://example.com/',
  };

  const { browser } = installBrowserMock({
    tabs: [{ id: 11, title: 'Example Domain', url: 'https://example.com/', active: true }],
    extractedText: actionResult,
  });

  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'pageAction',
    tool: 'inspect_tab',
    args: {},
  });

  assert.equal(resp.ok, true);
  assert.ok(resp.observation.includes('Page:'), 'title+url line required');
  assert.ok(resp.observation.includes('https://example.com/'));
});

test('pageAction read_content still works after inspect alias registration', async () => {
  const actionResult = {
    ok: true,
    observation: 'Page: News — https://news.example/\n\nHeadline text here.',
  };

  const { browser } = installBrowserMock({
    tabs: [{ id: 12, title: 'News', url: 'https://news.example/', active: true }],
    extractedText: actionResult,
  });

  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'pageAction',
    tool: 'read_content',
    args: {},
  });

  assert.equal(resp.ok, true);
  assert.ok(resp.observation.startsWith('Page:'));
});

// ─── T-TABS-INSPECT-2: inspect_tab_screenshot via captureVisibleTab ───────────

test('pageAction inspect_tab_screenshot returns data URL image + title/url', async () => {
  const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  const { browser } = installBrowserMock({
    tabs: [
      {
        id: 13,
        title: 'Visible Tab',
        url: 'https://visible.example/path',
        active: true,
        windowId: 1,
      },
    ],
    screenshot: dataUrl,
  });

  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'pageAction',
    tool: 'inspect_tab_screenshot',
    args: {},
  });

  assert.equal(resp.ok, true);
  assert.equal(typeof resp.image_url, 'string');
  assert.ok(resp.image_url.startsWith('data:image/'), `expected data URL, got: ${String(resp.image_url).slice(0, 40)}`);
  assert.ok(resp.observation.includes('Visible Tab'), `got: ${resp.observation}`);
  assert.ok(resp.observation.includes('https://visible.example/path'));
  assert.equal(resp.title, 'Visible Tab');
  assert.equal(resp.url, 'https://visible.example/path');
});

test('pageAction inspect_tab_screenshot errors when no active tab', async () => {
  const { browser } = installBrowserMock({ tabs: [] });

  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, {
    action: 'pageAction',
    tool: 'inspect_tab_screenshot',
    args: {},
  });

  assert.ok(resp.error, 'should error with no active tab');
});

// ─── Ollama contract regression ───────────────────────────────────────────────
// These tests verify the SUCCESS paths (failure paths already covered in messages.unit.test.js).
// Regression goal: consumers MUST read result.detected / result.ok, never result.status.

test('detectOllama: detected=true and models list when Ollama running', async () => {
  const { browser } = installBrowserMock();

  const mockFetch = makeFetch({
    '/api/tags': makeJsonResponse({
      models: [{ name: 'llama3.2:latest' }, { name: 'phi3:3.8b' }]
    })
  });

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  const resp = await sendMessage(browser, { action: 'detectOllama' });

  assert.equal(resp.detected, true,  'must use detected not status');
  assert.ok(Array.isArray(resp.models));
  assert.equal(resp.models.length, 2);
  assert.ok(resp.models.includes('llama3.2:latest'));
  assert.equal(resp.status, undefined, 'status field must NOT be present (contract regression)');
});

test('testOllamaModel: ok=true when model is present in Ollama', async () => {
  const { browser } = installBrowserMock();

  const mockFetch = makeFetch({
    '/api/tags': makeJsonResponse({
      models: [{ name: 'llama3.2:latest' }, { name: 'phi3:3.8b' }]
    })
  });

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  // Should match 'llama3.2' → 'llama3.2:latest' (startsWith logic in background.js)
  const resp = await sendMessage(browser, { action: 'testOllamaModel', model: 'llama3.2' });

  assert.equal(resp.ok, true,    'must use ok not status');
  assert.equal(resp.status, undefined, 'status field must NOT be present (contract regression)');
});

test('testOllamaModel: ok=false with error message when model not in Ollama', async () => {
  const { browser } = installBrowserMock();

  const mockFetch = makeFetch({
    '/api/tags': makeJsonResponse({
      models: [{ name: 'llama3.2:latest' }]
    })
  });

  const ctx = loadBackground({ browser, fetch: mockFetch });
  await ctx._ready;

  const resp = await sendMessage(browser, { action: 'testOllamaModel', model: 'mistral' });

  assert.equal(resp.ok, false);
  assert.ok(typeof resp.error === 'string', 'resp.error must be a string when ok=false');
  assert.ok(resp.error.includes('mistral'), `error should mention the model name, got: ${resp.error}`);
});
