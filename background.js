// background.js — service worker (brain of the extension)
// v0.2.0: tabCache persisted to browser.storage.local (survives worker suspension)
//
// Logger + emitEvent come from lib/observability.js (loaded first via manifest).

const logger = new WaldoTabsLogger('background');
const emitEvent = typeof waldoTabsEmitEvent === 'function' ? waldoTabsEmitEvent : () => {};

let tabCache = new Map();

function isGoogleDomain(url) {
  try {
    const host = new URL(url).hostname;
    return host === 'google.com' || host.endsWith('.google.com');
  } catch (err) {
    logger.warn('isGoogleDomain: invalid URL', url, err);
    return false;
  }
}

// ─── Cache Persistence ───────────────────────────────────────────────────────

// Load tabCache from storage on startup. Called on every worker wake.
async function loadTabCache() {
  const stored = await browser.storage.local.get('tabCache');
  if (stored.tabCache) {
    tabCache = new Map(Object.entries(stored.tabCache));
    logger.info(`Loaded ${tabCache.size} tabs from cache.`);
  }
}

// Save tabCache to storage. Call on every mutation.
async function persistTabCache() {
  const obj = Object.fromEntries(tabCache);
  await browser.storage.local.set({ tabCache: obj });
}

// Load on worker startup (first wake) and on extension install/update.
browser.runtime.onStartup.addListener(loadTabCache);
browser.runtime.onInstalled.addListener(loadTabCache);

// ─── Tab Tracking ─────────────────────────────────────────────────────────────

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url?.startsWith('http')) {
    updateTabCache(tabId, tab);
  }
});

browser.tabs.onActivated.addListener(async ({ tabId }) => {
  const key = String(tabId);
  if (tabCache.has(key)) {
    tabCache.get(key).lastActive = Date.now();
    await persistTabCache();
  }
});

browser.tabs.onRemoved.addListener(async (tabId) => {
  tabCache.delete(String(tabId));
  await persistTabCache();
});

// ─── Message Handlers ─────────────────────────────────────────────────────────

// NOTE (regression fix, 2026-07-02): this listener is declared `async`, so per Firefox's
// documented WebExtension semantics the listener's own resolved return value IS the response —
// calling `sendResponse(x)` and then `return true` does NOT work here (that pattern is only for
// non-async listeners). Mixing them meant every branch below silently discarded its real payload
// and resolved callers' `sendMessage()` awaits with the literal boolean `true` instead. Every
// branch now returns its value directly instead of calling sendResponse.
browser.runtime.onMessage.addListener(async (message, sender) => {
  if (message.action === 'initiateGoogleOAuth') {
    return await initiateGoogleOAuth();
  }

  if (message.action === 'getOAuthStatus') {
    return await getOAuthStatus();
  }

  if (message.action === 'disconnectGoogle') {
    return await disconnectGoogle();
  }

  if (message.action === 'optimizeTab') {
    const tab = await browser.tabs.get(message.tabId);
    if (isGoogleDomain(tab.url)) {
      return { success: true, skipped: 'google-domain' };
    }
    await prepareForDiscard(tab);
    return { success: true };
  }

  if (message.action === 'wakeTab') {
    await browser.tabs.reload(message.tabId);
    return { success: true };
  }

  if (message.action === 'getCachedState') {
    return { cache: Array.from(tabCache.entries()) };
  }

  if (message.action === 'getSettings') {
    const settings = await browser.storage.local.get('settings');
    return settings.settings || defaultSettings();
  }

  if (message.action === 'saveSettings') {
    await browser.storage.local.set({ settings: message.settings });
    // Best-effort OpenRouter /models cache refresh (T-TABS-AR-2). Never blocks
    // or fails the save when the network is down.
    if (
      message.settings &&
      message.settings._provider === 'openrouter' &&
      typeof refreshOpenRouterModelsCache === 'function'
    ) {
      try {
        await refreshOpenRouterModelsCache();
      } catch (err) {
        logger.warn('saveSettings: OpenRouter models cache refresh failed', err);
      }
    }
    return { success: true };
  }

  // ── ModelProfile — modalities / tools flags for agent catalog (T-TABS-AR-2) ─
  if (message.action === 'getModelProfile') {
    try {
      const settingsData = await browser.storage.local.get('settings');
      const settings =
        (message.settings && typeof message.settings === 'object'
          ? message.settings
          : null) ||
        settingsData.settings ||
        defaultSettings();
      const profile =
        typeof resolveModelProfileAsync === 'function'
          ? await resolveModelProfileAsync(settings)
          : typeof resolveModelProfile === 'function'
            ? resolveModelProfile(settings)
            : null;
      return { profile };
    } catch (err) {
      logger.warn('getModelProfile failed', err);
      return { error: err.message || String(err) };
    }
  }

  // ── Tool catalog for this turn (T-TABS-AR-3) ────────────────────────────────
  // Sidebar buildMessages lists only these tools in the system prompt.
  if (message.action === 'getToolCatalog') {
    try {
      const settingsData = await browser.storage.local.get('settings');
      const settings =
        (message.settings && typeof message.settings === 'object'
          ? message.settings
          : null) ||
        settingsData.settings ||
        defaultSettings();
      const profile =
        typeof resolveModelProfileAsync === 'function'
          ? await resolveModelProfileAsync(settings)
          : typeof resolveModelProfile === 'function'
            ? resolveModelProfile(settings)
            : { input_modalities: ['text'], output_modalities: ['text'] };
      const tools =
        typeof catalogFor === 'function'
          ? catalogFor(profile)
          : typeof allTools === 'function'
            ? allTools()
            : [];
      const serialized =
        typeof serializeTools === 'function' ? serializeTools(tools) : tools;
      const promptSection =
        typeof formatCatalogPromptSection === 'function'
          ? formatCatalogPromptSection(tools)
          : '';
      return {
        tools: serialized,
        promptSection,
        profile,
      };
    } catch (err) {
      logger.warn('getToolCatalog failed', err);
      return { error: err.message || String(err) };
    }
  }

  if (message.action === 'refreshOpenRouterModels') {
    try {
      if (typeof refreshOpenRouterModelsCache !== 'function') {
        return { success: false, error: 'model_profile not loaded' };
      }
      const cache = await refreshOpenRouterModelsCache();
      const count =
        cache && cache.byId
          ? Object.keys(cache.byId).length
          : cache && Array.isArray(cache.list)
            ? cache.list.length
            : 0;
      return {
        success: !!cache,
        fetchedAt: cache && cache.fetchedAt,
        modelCount: count,
      };
    } catch (err) {
      logger.warn('refreshOpenRouterModels failed', err);
      return { success: false, error: err.message || String(err) };
    }
  }

  // v0.2.0: return persisted cache for popup to reconstruct state
  if (message.action === 'loadPersistedCache') {
    await loadTabCache();
    return { cache: Array.from(tabCache.entries()) };
  }

  // ── Chat — general conversation + page Q&A ──────────────────────────────────
  // sidebar.js sends { action: 'chat', messages: [...], tool_choice? }
  // messages is a full conversation history; sidebar prepends page context when toggled.
  // T-TABS-AR-4: when profile.native_tools, attach OpenAI tools[] and return toolCall(s).
  if (message.action === 'chat') {
    try {
      const result = await callWithSavedSettings(message.messages, {
        maxTokens: 1000,
        enableTools: true,
        structured: true,
        tool_choice: message.tool_choice,
        tools: message.tools,
      });
      if (typeof result === 'string') {
        return { content: result };
      }
      return {
        content: result.content || '',
        toolCall: result.toolCall || null,
        toolCalls: Array.isArray(result.toolCalls) ? result.toolCalls : [],
      };
    } catch (err) {
      logger.error('chat: model call failed', err);
      const settingsData = await browser.storage.local.get('settings').catch(() => ({}));
      const s = settingsData.settings || {};
      await emitEvent('API_FAIL', {
        job: 'chat',
        severity: 'ERROR',
        message: String(err && err.message ? err.message : err).slice(0, 200),
        error_class: err && err.name ? err.name : 'Error',
        provider: s._provider || '',
        model: s.model || '',
      });
      return { error: err.message };
    }
  }

  // ── getPageContext — extract readable text from the active tab ───────────────
  // Returns { title, url, content } so sidebar can prepend it as context.
  if (message.action === 'getPageContext') {
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) return { error: 'No active tab' };

      const result = await browser.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          if (typeof window._waldoTabsQuickExtract === 'function') {
            return window._waldoTabsQuickExtract(6000);
          }
          return document.body?.innerText?.substring(0, 6000) || '';
        }
      });
      return {
        title:   tab.title || '',
        url:     tab.url   || '',
        content: result[0]?.result || ''
      };
    } catch (err) {
      logger.error('getPageContext: extraction failed', err);
      await emitEvent('API_FAIL', {
        job: 'getPageContext',
        severity: 'ERROR',
        message: String(err && err.message ? err.message : err).slice(0, 200),
        error_class: err && err.name ? err.name : 'Error',
      });
      return { error: err.message };
    }
  }

  // ── pageAction — execute a single primitive on the active tab ────────────────
  // sidebar.js sends { action: 'pageAction', tool, args } after user approves.
  // Tool ids resolve via lib/tools/registry.js only (T-TABS-AR-1).
  // Vision tools (inspect_tab_screenshot) run here via captureVisibleTab (T-TABS-INSPECT-2);
  // text/DOM tools run in content.js via _waldoTabsAction (T-TABS-INSPECT-1 aliases included).
  if (message.action === 'pageAction') {
    try {
      const { tool, args } = message;
      const def = typeof getTool === 'function' ? getTool(tool) : null;
      if (!def) {
        return { error: 'unknown_tool', tool: tool };
      }

      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) return { error: 'No active tab' };

      // Background-owned screenshot capture (same API as hibernate path)
      if (def.id === 'inspect_tab_screenshot') {
        try {
          const dataUrl = await browser.tabs.captureVisibleTab(tab.windowId, {
            format: 'png',
            quality: 75,
          });
          const title = tab.title || '(no title)';
          const url = tab.url || '';
          return {
            ok: true,
            observation: `Page: ${title} — ${url}\n\n[screenshot attached as image]`,
            image_url: dataUrl,
            title,
            url,
          };
        } catch (capErr) {
          return {
            error: capErr && capErr.message ? capErr.message : 'Screenshot capture failed',
            tool: def.id,
          };
        }
      }

      // Content-script tools: pass registry id (inspect_tab handled as read_content alias in content.js)
      const result = await browser.scripting.executeScript({
        target: { tabId: tab.id },
        func: (t, a) => {
          // All text/DOM primitives are defined in content.js via window._waldoTabsAction
          if (typeof window._waldoTabsAction !== 'function') {
            return { error: 'Content script not loaded. Try refreshing the page.' };
          }
          return window._waldoTabsAction(t, a);
        },
        args: [def.id, args || {}]
      });
      return result[0]?.result || { error: 'No result' };
    } catch (err) {
      logger.error('pageAction: tool execution failed', message.tool, err);
      await emitEvent('API_FAIL', {
        job: 'pageAction',
        severity: 'ERROR',
        message: String(err && err.message ? err.message : err).slice(0, 200),
        error_class: err && err.name ? err.name : 'Error',
        tool: message.tool || '',
      });
      return { error: err.message };
    }
  }

  // Ollama detection — popup.js / options.js call this to discover local Ollama
  // and list available models. Returns { detected: false, models: [] } on any error
  // so the popup can display a graceful "not found" state without throwing.
  if (message.action === 'detectOllama') {
    try {
      const resp = await fetch('http://localhost:11434/api/tags');
      if (resp.ok) {
        const data = await resp.json();
        const models = (data.models || []).map(m => m.name);
        return { detected: true, models };
      }
      return { detected: false, models: [] };
    } catch (err) {
      logger.warn('detectOllama: Ollama not reachable', err);
      return { detected: false, models: [] };
    }
  }

  // Ollama model validation — popup.js calls this before saving a model selection.
  // Checks whether the named model is present in Ollama's installed models list.
  // Matches by exact name or name-without-tag (e.g. 'llama3.2' matches 'llama3.2:latest').
  if (message.action === 'testOllamaModel') {
    try {
      const resp = await fetch('http://localhost:11434/api/tags');
      if (resp.ok) {
        const data = await resp.json();
        const models = (data.models || []).map(m => m.name);
        const matched = models.some(
          name => name === message.model || name.startsWith(message.model + ':')
        );
        return matched
          ? { ok: true }
          : { ok: false, error: `Model "${message.model}" not found in Ollama` };
      }
      return { ok: false, error: 'Ollama not reachable' };
    } catch (err) {
      return { ok: false, error: err.message || 'Connection failed' };
    }
  }
});

// ─── Core Functions ────────────────────────────────────────────────────────────

async function updateTabCache(tabId, tab) {
  const key = String(tabId);
  if (tabCache.has(key)) {
    tabCache.get(key).url = tab.url;
    tabCache.get(key).title = tab.title;
    tabCache.get(key).lastActive = Date.now();
  } else {
    tabCache.set(key, {
      url: tab.url,
      title: tab.title,
      screenshot: null,
      summary: null,
      lastActive: Date.now(),
      discarded: false
    });
  }
  await persistTabCache();
}

async function prepareForDiscard(tab) {
  try {
    // Capture screenshot before discarding
    const screenshot = await browser.tabs.captureVisibleTab(tab.windowId, {
      format: 'png',
      quality: 75
    });

    // Extract readable text via content script (Readability-powered)
    let rawText = '';
    try {
      const extractResult = await browser.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          if (typeof window._waldoTabsQuickExtract === 'function') {
            return window._waldoTabsQuickExtract(6000);
          }
          return document.body?.innerText?.substring(0, 6000) || '';
        }
      });
      rawText = extractResult[0]?.result || '';
    } catch (err) {
      logger.warn('Readability extraction failed, using innerText:', err);
      try {
        const fallback = await browser.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => document.body?.innerText?.substring(0, 6000) || ''
        });
        rawText = fallback[0]?.result || '';
      } catch (innerErr) {
        logger.error('prepareForDiscard: innerText fallback also failed for tab', tab.title, innerErr);
        rawText = '';
      }
    }

    // Optionally summarize via API (OpenRouter / local Ollama / Waldo / Google Gemini)
    const settingsData = await browser.storage.local.get('settings');
    const settings = settingsData.settings || defaultSettings();
    let summary;
    if (settings._provider === 'google') {
      const token = await getGoogleAccessToken();
      if (token) {
        try {
          summary = await callModelGemini([
            { role: 'user', content: `Summarize this webpage in 1-2 sentences: ${rawText.substring(0, 3000)}` }
          ], settings, token);
        } catch (err) {
          logger.error('prepareForDiscard: Gemini summarization failed for tab', tab.title, err);
          summary = rawText.substring(0, 500);
        }
      } else {
        summary = rawText.substring(0, 500);
      }
    } else {
      summary = settings.apiEndpoint
        ? await summarizeViaApi(rawText, settings)
        : rawText.substring(0, 500); // fallback: first 500 chars
    }

    tabCache.set(String(tab.id), {
      url: tab.url,
      title: tab.title,
      screenshot,
      summary,
      lastActive: tabCache.get(String(tab.id))?.lastActive || Date.now(),
      discarded: true
    });
    await persistTabCache(); // v0.2.0: persist after every discard

    await browser.tabs.discard(tab.id);
    logger.info(`Discarded: ${tab.title}`);
    emitEvent('TAB_DISCARD_OK', {
      job: 'hibernate',
      severity: 'INFO',
      message: `discarded tab ${tab.id}`,
      tabId: tab.id,
    });

  } catch (err) {
    logger.error('Failed to prepare tab:', tab.title, err);
    emitEvent('TAB_DISCARD_FAIL', {
      job: 'hibernate',
      severity: 'ERROR',
      message: String(err && err.message ? err.message : err).slice(0, 200),
      tabId: tab.id,
      error_class: err && err.name ? err.name : 'Error',
    });
  }
}

// ─── Unified model caller ─────────────────────────────────────────────────────

/**
 * Build a structured chat result from an OpenAI-compat completion message.
 * @param {object} message  choices[0].message
 * @returns {{ content: string, toolCalls: object[], toolCall: object|null }}
 */
function structuredFromMessage(message) {
  const msg = message && typeof message === 'object' ? message : {};
  const raw = msg.content;
  const content =
    raw == null ? '' : typeof raw === 'string' ? raw : String(raw);
  const toolCalls =
    typeof parseNativeToolCalls === 'function'
      ? parseNativeToolCalls(msg)
      : [];
  return {
    content,
    toolCalls,
    toolCall: toolCalls.length ? toolCalls[0] : null,
  };
}

// OpenAI-compatible — works with OpenRouter, Ollama, llama.cpp, WaldoAI, OpenAI, etc.
// T-TABS-AR-4: optional tools + tool_choice when profile.native_tools; returns
// structured { content, toolCall, toolCalls } when opts.structured or tools sent.
async function callModel(messages, settings, opts = {}) {
  const maxTokens = opts.maxTokens != null ? opts.maxTokens : 500;
  const tools = Array.isArray(opts.tools) ? opts.tools : null;
  const wantStructured = !!opts.structured || !!(tools && tools.length);

  const body = {
    model: settings.model || 'gpt-4o-mini',
    messages,
    max_tokens: maxTokens,
  };

  if (tools && tools.length > 0) {
    body.tools = tools;
    const choice =
      typeof normalizeToolChoice === 'function'
        ? normalizeToolChoice(opts.tool_choice)
        : opts.tool_choice || 'auto';
    body.tool_choice = choice || 'auto';
  }

  const requestOnce = async () => {
    const resp = await fetch(`${settings.apiEndpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(settings.apiKey ? { 'Authorization': `Bearer ${settings.apiKey}` } : {})
      },
      body: JSON.stringify(body)
    });
    if (!resp.ok) throw new Error(`API error ${resp.status}`);
    const data = await resp.json();
    const message = data.choices?.[0]?.message || {};
    return structuredFromMessage(message);
  };

  // Some fast/cheap models (e.g. GLM Flash variants) occasionally return a
  // completion with neither content nor a tool call under load. That's a
  // provider-side hiccup, not a request problem, so retry once before giving up.
  let structured = await requestOnce();
  if (!structured.content && !structured.toolCalls.length) {
    structured = await requestOnce();
  }

  if (!structured.content && !structured.toolCalls.length) {
    throw new Error('Empty response from model');
  }

  if (wantStructured) return structured;
  return structured.content;
}

// Google Gemini — separate path (different auth + endpoint shape)
// No native OpenAI tools schema here (profile.native_tools is false for google).
async function callModelGemini(messages, settings, accessToken, opts = {}) {
  const userContent = messages.filter(m => m.role !== 'system').map(m => m.content).join('\n');
  const systemPrompt = messages.find(m => m.role === 'system')?.content || '';
  const fullPrompt = systemPrompt ? `${systemPrompt}\n\n${userContent}` : userContent;
  const maxTokens = opts.maxTokens != null ? opts.maxTokens : 500;

  const model = encodeURIComponent(settings.model || 'gemini-2.0-flash');
  const resp = await fetch(
    `${settings.apiEndpoint}/v1beta3/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${accessToken}`  // OAuth token in header, never in URL
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: fullPrompt }] }],
        generationConfig: { maxOutputTokens: maxTokens }
      })
    }
  );
  if (!resp.ok) throw new Error(`Gemini error ${resp.status}`);
  const data = await resp.json();
  const content = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!content) throw new Error('Empty Gemini response');
  if (opts.structured) {
    return { content, toolCalls: [], toolCall: null };
  }
  return content;
}

/**
 * Resolve tools[] for a native function-calling turn.
 * Prefer explicit opts.tools (already OpenAI-shaped or ToolDef[]); else catalogFor(profile).
 * @returns {object[]|null} OpenAI tools[] or null when none
 */
function resolveOpenAIToolsForCall(profile, opts) {
  if (!opts || !opts.enableTools) return null;
  if (!profile || !profile.native_tools) return null;

  let list = null;
  if (Array.isArray(opts.tools) && opts.tools.length) {
    // Already OpenAI-shaped?
    if (opts.tools[0] && opts.tools[0].type === 'function' && opts.tools[0].function) {
      return opts.tools;
    }
    list = opts.tools;
  } else if (typeof catalogFor === 'function') {
    list = catalogFor(profile);
  } else if (typeof allTools === 'function') {
    list = allTools();
  }

  if (!list || !list.length) return null;
  if (typeof toOpenAITools === 'function') return toOpenAITools(list);
  return null;
}

// Dispatch to the right caller based on saved settings
async function callWithSavedSettings(messages, opts = {}) {
  const settingsData = await browser.storage.local.get('settings');
  const settings = settingsData.settings || defaultSettings();
  if (!settings.apiEndpoint) throw new Error('No AI provider configured. Open Settings to set one up.');

  // T-TABS-AR-3: strip image content parts when profile has no image input
  // T-TABS-AR-4: when enableTools + profile.native_tools, attach tools + tool_choice
  let shaped = messages;
  let profile = null;
  try {
    profile =
      typeof resolveModelProfileAsync === 'function'
        ? await resolveModelProfileAsync(settings)
        : typeof resolveModelProfile === 'function'
          ? resolveModelProfile(settings)
          : null;
    if (profile && typeof shapeMessagesForProfile === 'function') {
      shaped = shapeMessagesForProfile(messages, profile);
    }
  } catch (err) {
    logger.warn('callWithSavedSettings: profile/shape failed; sending unshaped', err);
    shaped = messages;
  }

  const callOpts = {
    maxTokens: opts.maxTokens != null ? opts.maxTokens : 500,
    structured: !!opts.structured,
    tool_choice: opts.tool_choice,
  };

  const openaiTools = resolveOpenAIToolsForCall(profile, opts);
  if (openaiTools && openaiTools.length) {
    callOpts.tools = openaiTools;
    // structured required so chat can read toolCall even when content is empty
    callOpts.structured = true;
  }

  if (settings._provider === 'google') {
    const token = await getGoogleAccessToken();
    if (!token) throw new Error('Google not connected. Open Settings and connect your Google account.');
    return callModelGemini(shaped, settings, token, callOpts);
  }
  return callModel(shaped, settings, callOpts);
}

async function summarizeViaApi(text, settings) {
  // Thin wrapper — delegates to callModel so summarisation stays in sync
  try {
    return await callModel([
      { role: 'system', content: 'Summarize this webpage content in 1-2 sentences.' },
      { role: 'user',   content: text.substring(0, 4000) }
    ], settings, { maxTokens: 100 });
  } catch (err) {
    logger.error('summarizeViaApi: API summarization failed', err);
    emitEvent('SUMMARY_FAIL', {
      job: 'summary',
      severity: 'ERROR',
      message: String(err && err.message ? err.message : err).slice(0, 200),
      error_class: err && err.name ? err.name : 'Error',
    });
    return text.substring(0, 500);
  }
}

function shouldDiscard(tab, settings) {
  const cached = tabCache.get(String(tab.id));
  if (!cached) return false;
  const idleMs = (settings.idleMinutes || 30) * 60 * 1000;
  return Date.now() - cached.lastActive > idleMs;
}

function defaultSettings() {
  // agent_default from lib/model_presets.js / models/presets.json (T-TABS-PRESET-1)
  const agentModel =
    (typeof agentDefaultModel === 'function' && agentDefaultModel()) ||
    'qwen/qwen3-32b';
  return {
    apiEndpoint: '',
    apiKey: '',
    model: agentModel,
    idleMinutes: 30,
    autoOptimize: false,
    // Per-turn tool-call ceiling — a cost/runaway-loop backstop, not a normal-task
    // limit. Legitimate multi-step work can need 20-40+ distinct calls; this only
    // needs to catch genuinely pathological behavior. See the loop-repeat guard in
    // sidebar.js for the actual "is this stuck" signal (2026-09-06).
    maxActionsPerTurn: 40
  };
}

// ─── Auto-Optimization Loop ──────────────────────────────────────────────────────

// Fires every 5 minutes when autoOptimize is enabled.
// v0.2.0: also re-loads cache from storage first in case worker was suspended.
setInterval(async () => {
  // Re-hydrate from storage in case worker was killed since last interval
  await loadTabCache();

  const settingsData = await browser.storage.local.get('settings');
  const settings = settingsData.settings || defaultSettings();
  if (!settings.autoOptimize) return;

  const tabs = await browser.tabs.query({ active: false, discarded: false });
  for (const tab of tabs) {
    if (tab.id && shouldDiscard(tab, settings)) {
      await prepareForDiscard(tab);
    }
  }
}, 5 * 60 * 1000);

// ─── OAuth Bridge (Google AI / Gemini) ─────────────────────────────────────────

const OAUTH_CONFIG = {
  google: {
    authUrl: 'https://accounts.google.com/o/oauth2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    clientId: 'YOUR_GOOGLE_OAUTH_CLIENT_ID', // TODO: Replace with real client ID from Google Cloud Console
    scopes: 'https://www.googleapis.com/auth/generative-language.retriever',
  }
};

function getOAuthRedirectUri() {
  return browser.identity.getRedirectURL();
}

async function initiateGoogleOAuth() {
  const config = OAUTH_CONFIG.google;
  const redirectUri = getOAuthRedirectUri();

  const authUrl = new URL(config.authUrl);
  authUrl.searchParams.set('client_id', config.clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', config.scopes);
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');

  try {
    const responseUrl = await browser.identity.launchWebAuthFlow({
      url: authUrl.toString(),
      interactive: true
    });

    const params = new URL(responseUrl);
    const code = params.searchParams.get('code');
    if (!code) throw new Error('No authorization code returned');

    const tokenData = await exchangeCodeForToken(code, redirectUri);

    await browser.storage.session.set({
      'oauth_google_access_token': tokenData.access_token,
      'oauth_google_refresh_token': tokenData.refresh_token,
      'oauth_google_expiry': Date.now() + (tokenData.expires_in * 1000),
      'oauth_google_connected': true
    });

    return { success: true, provider: 'google' };
  } catch (err) {
    logger.error('Google OAuth failed:', err);
    emitEvent('OAUTH_FAIL', {
      job: 'oauth',
      severity: 'ERROR',
      message: String(err && err.message ? err.message : err).slice(0, 200),
    });
    return { success: false, error: err.message, provider: 'google' };
  }
}

async function exchangeCodeForToken(code, redirectUri) {
  const config = OAUTH_CONFIG.google;
  const resp = await fetch(config.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code'
    })
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(`Token exchange failed: ${err.error_description || resp.status}`);
  }
  return resp.json();
}

async function getGoogleAccessToken() {
  const stored = await browser.storage.session.get([
    'oauth_google_access_token',
    'oauth_google_refresh_token',
    'oauth_google_expiry',
    'oauth_google_connected'
  ]);

  if (!stored.oauth_google_connected) return null;

  // Refresh if within 5 minutes of expiry
  const fiveMin = 5 * 60 * 1000;
  if (stored.oauth_google_expiry - Date.now() < fiveMin) {
    try {
      const resp = await fetch(OAUTH_CONFIG.google.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: OAUTH_CONFIG.google.clientId,
          refresh_token: stored.oauth_google_refresh_token,
          grant_type: 'refresh_token'
        })
      });
      const data = await resp.json();
      await browser.storage.session.set({
        'oauth_google_access_token': data.access_token,
        'oauth_google_expiry': Date.now() + (data.expires_in * 1000)
      });
      return data.access_token;
    } catch (err) {
      logger.error('getGoogleAccessToken: token refresh failed, using cached token', err);
      return stored.oauth_google_access_token;
    }
  }
  return stored.oauth_google_access_token;
}

async function getOAuthStatus() {
  const stored = await browser.storage.session.get('oauth_google_connected');
  return { google: stored.oauth_google_connected || false };
}

async function disconnectGoogle() {
  await browser.storage.session.remove([
    'oauth_google_access_token',
    'oauth_google_refresh_token',
    'oauth_google_expiry',
    'oauth_google_connected'
  ]);
  return { success: true };
}

async function summarizeViaGoogleGemini(text, apiEndpoint, accessToken) {
  try {
    const resp = await fetch(`${apiEndpoint}/v1beta3/models/gemini-2.0-flash:generateContent?key=${accessToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `Summarize this in 1-2 sentences: ${text.substring(0, 3000)}` }] }],
        generationConfig: { maxOutputTokens: 100 }
      })
    });
    const data = await resp.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text || text.substring(0, 500);
  } catch (err) {
    logger.error('summarizeViaGoogleGemini: Gemini fetch failed', err);
    return text.substring(0, 500);
  }
}

// ─── Init ─────────────────────────────────────────────────────────────────────
// Initial load on first script execution (onStartup may not fire if worker already running)
loadTabCache();
