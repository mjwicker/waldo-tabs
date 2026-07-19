// lib/model_profile.js — ModelProfile resolver + OpenRouter /models cache (T-TABS-AR-2)
// Loaded by manifest background.scripts before background.js; Node tests via module.exports.
//
// Profile shape:
//   {
//     input_modalities: string[],   // e.g. ['text','image']
//     output_modalities: string[],  // e.g. ['text']
//     context_length: number|null,
//     native_tools: boolean,
//     agent_depth: number,          // 1 = basic, 2 = standard, 3 = deep
//     source: 'openrouter'|'ollama'|'google'|'user'|'heuristic',
//     model_id: string
//   }

'use strict';

const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const OPENROUTER_MODELS_CACHE_KEY = 'openrouterModelsCache';
const OPENROUTER_MODELS_TTL_MS = 24 * 60 * 60 * 1000; // 24h

const DEFAULT_CONTEXT_LENGTH = 8192;
const DEFAULT_AGENT_DEPTH = 1;

// ─── pure helpers (unit-testable without browser) ─────────────────────────────

function isOpenRouterCacheFresh(cache, nowMs, ttlMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const ttl = typeof ttlMs === 'number' ? ttlMs : OPENROUTER_MODELS_TTL_MS;
  if (!cache || typeof cache.fetchedAt !== 'number') return false;
  return now - cache.fetchedAt < ttl;
}

function findOpenRouterModelEntry(cache, modelId) {
  if (!cache || !modelId) return null;
  const id = String(modelId);
  if (cache.byId && cache.byId[id]) return cache.byId[id];
  if (Array.isArray(cache.list)) {
    return cache.list.find((m) => m && m.id === id) || null;
  }
  return null;
}

function looksVisionModelId(modelId) {
  if (!modelId) return false;
  const s = String(modelId).toLowerCase();
  return /vision|llava|moondream|minicpm-v|qwen2-?vl|qwen-?vl|gemini|gpt-4o|gpt-4\.1|gpt-4-turbo|claude-3|claude-sonnet|claude-opus|pixtral|internvl|phi-3-vision|muse-spark|flash-001|flash-exp/.test(
    s
  );
}

/** Providers known to expose OpenAI-compat `tools` / `tool_calls` at the API layer. */
function isKnownOpenAICompatProvider(provider) {
  const p = String(provider || '').toLowerCase();
  return p === 'openai' || p === 'openrouter' || p === 'waldo';
}

function profileFromOpenRouterEntry(entry, modelId) {
  const arch = (entry && entry.architecture) || {};
  let inputs = Array.isArray(arch.input_modalities)
    ? arch.input_modalities.slice()
    : null;
  let outputs = Array.isArray(arch.output_modalities)
    ? arch.output_modalities.slice()
    : null;

  // Fallback: parse "text+image->text" modality string when arrays missing
  if ((!inputs || !inputs.length) && typeof arch.modality === 'string') {
    const left = arch.modality.split('->')[0] || '';
    inputs = left.split('+').map((s) => s.trim()).filter(Boolean);
  }
  if ((!outputs || !outputs.length) && typeof arch.modality === 'string') {
    const right = arch.modality.split('->')[1] || 'text';
    outputs = right.split('+').map((s) => s.trim()).filter(Boolean);
  }

  if (!inputs || !inputs.length) inputs = ['text'];
  if (!outputs || !outputs.length) outputs = ['text'];

  const ctx =
    typeof entry.context_length === 'number'
      ? entry.context_length
      : typeof arch.context_length === 'number'
        ? arch.context_length
        : null;

  const params = Array.isArray(entry.supported_parameters)
    ? entry.supported_parameters
    : [];
  const native_tools = params.includes('tools');

  return {
    input_modalities: inputs,
    output_modalities: outputs,
    context_length: ctx,
    native_tools,
    agent_depth: native_tools ? 3 : 2,
    source: 'openrouter',
    model_id: modelId || (entry && entry.id) || '',
  };
}

function heuristicProfile(provider, modelId) {
  const p = String(provider || '').toLowerCase();
  const id = modelId ? String(modelId) : '';
  const vision = looksVisionModelId(id) || (p === 'google' && /gemini/i.test(id));

  let input_modalities = vision ? ['text', 'image'] : ['text'];
  let native_tools = false;
  let agent_depth = DEFAULT_AGENT_DEPTH;
  let context_length = DEFAULT_CONTEXT_LENGTH;
  let source = 'heuristic';

  if (p === 'openai') {
    native_tools = true;
    agent_depth = 3;
    context_length = 128000;
  } else if (p === 'openrouter') {
    // Cache miss: API layer supports tools broadly; modalities from name only
    native_tools = true;
    agent_depth = 2;
    context_length = 32768;
  } else if (p === 'google') {
    source = 'google';
    native_tools = false; // Gemini uses a different tool schema
    if (vision || /gemini/i.test(id)) {
      input_modalities = ['text', 'image'];
    }
    context_length = 1000000;
    agent_depth = 2;
  } else if (p === 'ollama') {
    source = 'ollama';
    native_tools = false; // conservative — many local tags lack tools
    context_length = 8192;
    agent_depth = 1;
  } else if (p === 'custom' || p === 'waldo') {
    native_tools = p === 'waldo'; // Waldo hub is OpenAI-compat with tools intent
    context_length = 8192;
  }

  return {
    input_modalities,
    output_modalities: ['text'],
    context_length,
    native_tools,
    agent_depth,
    source,
    model_id: id,
  };
}

function textOnlyConservative(modelId, provider) {
  return {
    input_modalities: ['text'],
    output_modalities: ['text'],
    context_length: DEFAULT_CONTEXT_LENGTH,
    native_tools: isKnownOpenAICompatProvider(provider),
    agent_depth: DEFAULT_AGENT_DEPTH,
    source: 'heuristic',
    model_id: modelId ? String(modelId) : '',
  };
}

/**
 * Apply optional settings overrides (escape hatch when metadata is wrong/offline).
 * Supported fields (camelCase or snake_case):
 *   forceVision / force_vision
 *   forceTextOnly / force_text_only
 *   nativeTools / native_tools  (boolean)
 *   agentDepth / agent_depth    (number)
 */
function applySettingsOverrides(profile, settings) {
  if (!settings || typeof settings !== 'object') return profile;
  const out = Object.assign({}, profile, {
    input_modalities: (profile.input_modalities || ['text']).slice(),
    output_modalities: (profile.output_modalities || ['text']).slice(),
  });
  let overridden = false;

  const forceTextOnly = settings.forceTextOnly ?? settings.force_text_only;
  const forceVision = settings.forceVision ?? settings.force_vision;
  const nativeTools = settings.nativeTools ?? settings.native_tools;
  const agentDepth = settings.agentDepth ?? settings.agent_depth;

  if (forceTextOnly === true) {
    out.input_modalities = ['text'];
    overridden = true;
  } else if (forceVision === true) {
    if (!out.input_modalities.includes('image')) {
      out.input_modalities = out.input_modalities.concat(['image']);
    }
    overridden = true;
  }

  if (nativeTools === true || nativeTools === false) {
    out.native_tools = !!nativeTools;
    overridden = true;
  }

  if (agentDepth !== undefined && agentDepth !== null && agentDepth !== '') {
    const n = Number(agentDepth);
    if (!Number.isNaN(n)) {
      out.agent_depth = n;
      overridden = true;
    }
  }

  if (overridden) out.source = 'user';
  return out;
}

/**
 * Resolve a ModelProfile from settings + optional OpenRouter cache.
 * Pure / sync when openRouterCache is passed or not needed.
 *
 * @param {object} settings  extension settings ({ _provider, model, ... })
 * @param {object} [opts]
 * @param {object} [opts.openRouterCache]  cached OpenRouter payload
 * @returns {object} ModelProfile
 */
function resolveModelProfile(settings, opts) {
  const s = settings || {};
  const options = opts || {};
  const provider = String(s._provider || '').toLowerCase();
  const modelId = s.model != null ? String(s.model).trim() : '';

  // Missing model id → conservative text-only
  if (!modelId) {
    return applySettingsOverrides(textOnlyConservative('', provider), s);
  }

  if (provider === 'openrouter') {
    const entry = findOpenRouterModelEntry(options.openRouterCache, modelId);
    if (entry) {
      return applySettingsOverrides(profileFromOpenRouterEntry(entry, modelId), s);
    }
    // Cache miss / no cache: name heuristics
    return applySettingsOverrides(heuristicProfile('openrouter', modelId), s);
  }

  return applySettingsOverrides(heuristicProfile(provider, modelId), s);
}

// ─── storage + network (browser or injected deps) ─────────────────────────────

function _defaultStorage() {
  if (typeof browser !== 'undefined' && browser.storage && browser.storage.local) {
    return browser.storage.local;
  }
  return null;
}

function _defaultFetch() {
  if (typeof fetch === 'function') return fetch;
  return null;
}

function indexOpenRouterModels(list) {
  const byId = Object.create(null);
  const compact = [];
  for (const m of list || []) {
    if (!m || !m.id) continue;
    const entry = {
      id: m.id,
      context_length: m.context_length,
      architecture: m.architecture
        ? {
            modality: m.architecture.modality,
            input_modalities: m.architecture.input_modalities,
            output_modalities: m.architecture.output_modalities,
          }
        : undefined,
      supported_parameters: Array.isArray(m.supported_parameters)
        ? m.supported_parameters
        : undefined,
    };
    byId[m.id] = entry;
    compact.push(entry);
  }
  return { byId, list: compact };
}

/**
 * Read cache from storage (may be stale or missing).
 * @param {object} [deps] { storage, now }
 */
async function getOpenRouterModelsCache(deps) {
  const d = deps || {};
  const storage = d.storage || _defaultStorage();
  if (!storage) return null;
  const data = await storage.get(OPENROUTER_MODELS_CACHE_KEY);
  return (data && data[OPENROUTER_MODELS_CACHE_KEY]) || null;
}

/**
 * Fetch OpenRouter /models and write cache. Best-effort: on network failure
 * returns existing (possibly stale) cache or null — never throws for callers
 * that use the soft wrapper.
 *
 * @param {object} [deps] { storage, fetch, now }
 * @returns {Promise<object|null>} cache object
 */
async function refreshOpenRouterModelsCache(deps) {
  const d = deps || {};
  const storage = d.storage || _defaultStorage();
  const fetchFn = d.fetch || _defaultFetch();
  const now = typeof d.now === 'function' ? d.now() : Date.now();

  if (!fetchFn) {
    return storage ? getOpenRouterModelsCache({ storage }) : null;
  }

  try {
    const resp = await fetchFn(OPENROUTER_MODELS_URL);
    if (!resp || !resp.ok) {
      throw new Error(
        `OpenRouter models HTTP ${resp ? resp.status : 'no-response'}`
      );
    }
    const body = await resp.json();
    const rawList = body.data || body.models || [];
    const indexed = indexOpenRouterModels(rawList);
    const cache = {
      fetchedAt: now,
      byId: indexed.byId,
      list: indexed.list,
    };
    if (storage) {
      await storage.set({ [OPENROUTER_MODELS_CACHE_KEY]: cache });
    }
    return cache;
  } catch (err) {
    // Soft fail — keep prior cache if any
    if (storage) {
      try {
        return await getOpenRouterModelsCache({ storage });
      } catch (_) {
        return null;
      }
    }
    return null;
  }
}

/**
 * Return fresh cache, refreshing if TTL expired. Best-effort (no throw on net fail).
 */
async function ensureOpenRouterModelsCache(deps) {
  const d = deps || {};
  const now = typeof d.now === 'function' ? d.now() : Date.now();
  const existing = await getOpenRouterModelsCache(d);
  if (isOpenRouterCacheFresh(existing, now)) return existing;
  return refreshOpenRouterModelsCache(d);
}

/**
 * Resolve profile for current settings, reading OpenRouter cache from storage
 * when provider is openrouter. Does not force a network refresh (use
 * ensureOpenRouterModelsCache / refreshOpenRouterModelsCache separately).
 *
 * @param {object} settings
 * @param {object} [deps] { storage, openRouterCache, now, fetch }
 */
async function resolveModelProfileAsync(settings, deps) {
  const d = deps || {};
  const s = settings || {};
  const provider = String(s._provider || '').toLowerCase();

  let openRouterCache = d.openRouterCache;
  if (provider === 'openrouter' && !openRouterCache) {
    openRouterCache = await getOpenRouterModelsCache(d);
  }

  return resolveModelProfile(s, { openRouterCache });
}

// ─── Browser global ───────────────────────────────────────────────────────────

if (typeof globalThis !== 'undefined') {
  globalThis.OPENROUTER_MODELS_CACHE_KEY = OPENROUTER_MODELS_CACHE_KEY;
  globalThis.OPENROUTER_MODELS_TTL_MS = OPENROUTER_MODELS_TTL_MS;
  globalThis.OPENROUTER_MODELS_URL = OPENROUTER_MODELS_URL;
  globalThis.isOpenRouterCacheFresh = isOpenRouterCacheFresh;
  globalThis.findOpenRouterModelEntry = findOpenRouterModelEntry;
  globalThis.resolveModelProfile = resolveModelProfile;
  globalThis.resolveModelProfileAsync = resolveModelProfileAsync;
  globalThis.refreshOpenRouterModelsCache = refreshOpenRouterModelsCache;
  globalThis.ensureOpenRouterModelsCache = ensureOpenRouterModelsCache;
  globalThis.getOpenRouterModelsCache = getOpenRouterModelsCache;
  globalThis.applySettingsOverrides = applySettingsOverrides;
  globalThis.profileFromOpenRouterEntry = profileFromOpenRouterEntry;
}

// ─── Node export (tests) ──────────────────────────────────────────────────────

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    OPENROUTER_MODELS_URL,
    OPENROUTER_MODELS_CACHE_KEY,
    OPENROUTER_MODELS_TTL_MS,
    DEFAULT_CONTEXT_LENGTH,
    DEFAULT_AGENT_DEPTH,
    isOpenRouterCacheFresh,
    findOpenRouterModelEntry,
    looksVisionModelId,
    isKnownOpenAICompatProvider,
    profileFromOpenRouterEntry,
    heuristicProfile,
    textOnlyConservative,
    applySettingsOverrides,
    resolveModelProfile,
    resolveModelProfileAsync,
    getOpenRouterModelsCache,
    refreshOpenRouterModelsCache,
    ensureOpenRouterModelsCache,
    indexOpenRouterModels,
  };
}
