// model_profile.unit.test.js — T-TABS-AR-2 ModelProfile + OpenRouter cache
'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const mp = require(path.join(root, 'lib', 'model_profile.js'));

// ── Fixtures ──────────────────────────────────────────────────────────────────

/** Muse Spark-class multimodal OpenRouter entry */
const MUSE_SPARK_ENTRY = {
  id: 'meta/muse-spark-1.1',
  context_length: 1048576,
  architecture: {
    modality: 'text+image+file+audio+video->text',
    input_modalities: ['text', 'image', 'video', 'file', 'audio'],
    output_modalities: ['text'],
  },
  supported_parameters: ['max_tokens', 'temperature', 'tools', 'tool_choice'],
};

/** Text-only OpenRouter entry (agent default class) */
const QWEN_TEXT_ENTRY = {
  id: 'qwen/qwen3-32b',
  context_length: 131072,
  architecture: {
    modality: 'text->text',
    input_modalities: ['text'],
    output_modalities: ['text'],
  },
  supported_parameters: ['max_tokens', 'temperature', 'tools', 'tool_choice'],
};

function cacheFromEntries(entries, fetchedAt) {
  const { byId, list } = mp.indexOpenRouterModels(entries);
  return { fetchedAt: fetchedAt ?? 1_000_000, byId, list };
}

// ── Vision / text-only from OpenRouter architecture ───────────────────────────

test('Muse Spark-class fixture → image in input_modalities', () => {
  const profile = mp.resolveModelProfile(
    { _provider: 'openrouter', model: 'meta/muse-spark-1.1' },
    { openRouterCache: cacheFromEntries([MUSE_SPARK_ENTRY]) }
  );
  assert.ok(profile.input_modalities.includes('image'), 'image modality expected');
  assert.ok(profile.input_modalities.includes('text'));
  assert.ok(profile.input_modalities.includes('video'));
  assert.deepEqual(profile.output_modalities, ['text']);
  assert.equal(profile.context_length, 1048576);
  assert.equal(profile.native_tools, true);
  assert.equal(profile.source, 'openrouter');
  assert.equal(profile.model_id, 'meta/muse-spark-1.1');
});

test('text-only fixture → image false', () => {
  const profile = mp.resolveModelProfile(
    { _provider: 'openrouter', model: 'qwen/qwen3-32b' },
    { openRouterCache: cacheFromEntries([QWEN_TEXT_ENTRY]) }
  );
  assert.ok(!profile.input_modalities.includes('image'), 'must not claim vision');
  assert.deepEqual(profile.input_modalities, ['text']);
  assert.equal(profile.context_length, 131072);
  assert.equal(profile.source, 'openrouter');
  assert.equal(profile.native_tools, true); // supported_parameters includes tools
});

test('profileFromOpenRouterEntry maps architecture fields', () => {
  const p = mp.profileFromOpenRouterEntry(MUSE_SPARK_ENTRY, MUSE_SPARK_ENTRY.id);
  assert.ok(p.input_modalities.includes('image'));
  assert.equal(p.context_length, 1048576);
  assert.equal(p.native_tools, true);
});

// ── Missing model id ──────────────────────────────────────────────────────────

test('missing model id → conservative text-only', () => {
  const profile = mp.resolveModelProfile({ _provider: 'ollama', model: '' });
  assert.deepEqual(profile.input_modalities, ['text']);
  assert.ok(!profile.input_modalities.includes('image'));
  assert.equal(profile.native_tools, false);
  assert.equal(profile.model_id, '');
  assert.equal(profile.source, 'heuristic');
});

test('missing model id + openai provider → text-only but native_tools true', () => {
  const profile = mp.resolveModelProfile({ _provider: 'openai', model: '   ' });
  assert.deepEqual(profile.input_modalities, ['text']);
  assert.equal(profile.native_tools, true, 'known OpenAI-compat provider');
});

test('missing model id + google → native_tools false', () => {
  const profile = mp.resolveModelProfile({ _provider: 'google' });
  assert.deepEqual(profile.input_modalities, ['text']);
  assert.equal(profile.native_tools, false);
});

// ── Heuristics (Ollama / Google / no cache) ───────────────────────────────────

test('ollama vision-ish name gets image modality heuristically', () => {
  const profile = mp.resolveModelProfile({
    _provider: 'ollama',
    model: 'llava:latest',
  });
  assert.ok(profile.input_modalities.includes('image'));
  assert.equal(profile.source, 'ollama');
  assert.equal(profile.native_tools, false);
});

test('ollama plain llama is text-only', () => {
  const profile = mp.resolveModelProfile({
    _provider: 'ollama',
    model: 'llama3.2',
  });
  assert.deepEqual(profile.input_modalities, ['text']);
  assert.equal(profile.source, 'ollama');
});

test('google gemini heuristic includes image', () => {
  const profile = mp.resolveModelProfile({
    _provider: 'google',
    model: 'gemini-2.0-flash',
  });
  assert.ok(profile.input_modalities.includes('image'));
  assert.equal(profile.source, 'google');
  assert.equal(profile.native_tools, false);
});

test('openrouter cache miss falls back to name heuristic (muse-spark)', () => {
  const profile = mp.resolveModelProfile({
    _provider: 'openrouter',
    model: 'meta/muse-spark-1.1',
  });
  assert.ok(profile.input_modalities.includes('image'));
  assert.equal(profile.source, 'heuristic');
});

// ── User overrides ────────────────────────────────────────────────────────────

test('force_text_only override strips image even for Muse Spark', () => {
  const profile = mp.resolveModelProfile(
    {
      _provider: 'openrouter',
      model: 'meta/muse-spark-1.1',
      force_text_only: true,
    },
    { openRouterCache: cacheFromEntries([MUSE_SPARK_ENTRY]) }
  );
  assert.deepEqual(profile.input_modalities, ['text']);
  assert.equal(profile.source, 'user');
});

test('forceVision override adds image for text model', () => {
  const profile = mp.resolveModelProfile(
    {
      _provider: 'openrouter',
      model: 'qwen/qwen3-32b',
      forceVision: true,
    },
    { openRouterCache: cacheFromEntries([QWEN_TEXT_ENTRY]) }
  );
  assert.ok(profile.input_modalities.includes('image'));
  assert.equal(profile.source, 'user');
});

test('native_tools and agent_depth overrides', () => {
  const profile = mp.resolveModelProfile({
    _provider: 'ollama',
    model: 'llama3.2',
    native_tools: true,
    agent_depth: 5,
  });
  assert.equal(profile.native_tools, true);
  assert.equal(profile.agent_depth, 5);
  assert.equal(profile.source, 'user');
});

// ── Cache TTL (injected clock + storage mocks) ────────────────────────────────

describe('OpenRouter cache TTL', () => {
  test('isOpenRouterCacheFresh: within 24h is fresh', () => {
    const fetchedAt = 1_000_000;
    const cache = { fetchedAt };
    assert.equal(
      mp.isOpenRouterCacheFresh(cache, fetchedAt + 1000),
      true
    );
    assert.equal(
      mp.isOpenRouterCacheFresh(
        cache,
        fetchedAt + mp.OPENROUTER_MODELS_TTL_MS - 1
      ),
      true
    );
  });

  test('isOpenRouterCacheFresh: at/after TTL is stale', () => {
    const fetchedAt = 1_000_000;
    const cache = { fetchedAt };
    assert.equal(
      mp.isOpenRouterCacheFresh(
        cache,
        fetchedAt + mp.OPENROUTER_MODELS_TTL_MS
      ),
      false
    );
    assert.equal(
      mp.isOpenRouterCacheFresh(
        cache,
        fetchedAt + mp.OPENROUTER_MODELS_TTL_MS + 50
      ),
      false
    );
  });

  test('isOpenRouterCacheFresh: missing fetchedAt is stale', () => {
    assert.equal(mp.isOpenRouterCacheFresh({}, Date.now()), false);
    assert.equal(mp.isOpenRouterCacheFresh(null, Date.now()), false);
  });

  test('refreshOpenRouterModelsCache writes storage with fetchedAt', async () => {
    const store = {};
    const storage = {
      async get(key) {
        if (typeof key === 'string') return { [key]: store[key] };
        return {};
      },
      async set(obj) {
        Object.assign(store, obj);
      },
    };
    const now = 5_000_000;
    const body = { data: [MUSE_SPARK_ENTRY, QWEN_TEXT_ENTRY] };
    const fetchFn = async () => ({
      ok: true,
      status: 200,
      json: async () => body,
    });

    const cache = await mp.refreshOpenRouterModelsCache({
      storage,
      fetch: fetchFn,
      now: () => now,
    });

    assert.ok(cache);
    assert.equal(cache.fetchedAt, now);
    assert.ok(cache.byId['meta/muse-spark-1.1']);
    assert.equal(
      store[mp.OPENROUTER_MODELS_CACHE_KEY].fetchedAt,
      now
    );
  });

  test('ensureOpenRouterModelsCache skips network when TTL fresh', async () => {
    let fetchCalls = 0;
    const now = 10_000_000;
    const existing = cacheFromEntries([QWEN_TEXT_ENTRY], now - 1000);
    const store = { [mp.OPENROUTER_MODELS_CACHE_KEY]: existing };
    const storage = {
      async get(key) {
        if (typeof key === 'string') return { [key]: store[key] };
        return {};
      },
      async set(obj) {
        Object.assign(store, obj);
      },
    };
    const fetchFn = async () => {
      fetchCalls += 1;
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    };

    const cache = await mp.ensureOpenRouterModelsCache({
      storage,
      fetch: fetchFn,
      now: () => now,
    });
    assert.equal(fetchCalls, 0, 'must not hit network when cache is fresh');
    assert.equal(cache.fetchedAt, existing.fetchedAt);
  });

  test('ensureOpenRouterModelsCache refreshes when TTL expired', async () => {
    let fetchCalls = 0;
    const now = 10_000_000;
    const staleAt = now - mp.OPENROUTER_MODELS_TTL_MS - 1;
    const existing = cacheFromEntries([QWEN_TEXT_ENTRY], staleAt);
    const store = { [mp.OPENROUTER_MODELS_CACHE_KEY]: existing };
    const storage = {
      async get(key) {
        if (typeof key === 'string') return { [key]: store[key] };
        return {};
      },
      async set(obj) {
        Object.assign(store, obj);
      },
    };
    const fetchFn = async () => {
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [MUSE_SPARK_ENTRY] }),
      };
    };

    const cache = await mp.ensureOpenRouterModelsCache({
      storage,
      fetch: fetchFn,
      now: () => now,
    });
    assert.equal(fetchCalls, 1);
    assert.equal(cache.fetchedAt, now);
    assert.ok(cache.byId['meta/muse-spark-1.1']);
  });

  test('refreshOpenRouterModelsCache soft-fails and returns stale cache', async () => {
    const now = 20_000_000;
    const existing = cacheFromEntries([QWEN_TEXT_ENTRY], now - 1);
    const store = { [mp.OPENROUTER_MODELS_CACHE_KEY]: existing };
    const storage = {
      async get(key) {
        if (typeof key === 'string') return { [key]: store[key] };
        return {};
      },
      async set(obj) {
        Object.assign(store, obj);
      },
    };
    const fetchFn = async () => {
      throw new Error('network down');
    };

    const cache = await mp.refreshOpenRouterModelsCache({
      storage,
      fetch: fetchFn,
      now: () => now,
    });
    assert.ok(cache);
    assert.equal(cache.fetchedAt, existing.fetchedAt);
    assert.ok(cache.byId['qwen/qwen3-32b']);
  });
});

// ── Async resolve uses storage cache ──────────────────────────────────────────

test('resolveModelProfileAsync reads openrouterModelsCache from storage', async () => {
  const cache = cacheFromEntries([MUSE_SPARK_ENTRY], Date.now());
  const store = { [mp.OPENROUTER_MODELS_CACHE_KEY]: cache };
  const storage = {
    async get(key) {
      if (typeof key === 'string') return { [key]: store[key] };
      return {};
    },
  };
  const profile = await mp.resolveModelProfileAsync(
    { _provider: 'openrouter', model: 'meta/muse-spark-1.1' },
    { storage }
  );
  assert.ok(profile.input_modalities.includes('image'));
  assert.equal(profile.source, 'openrouter');
});

// ── Manifest load order ───────────────────────────────────────────────────────

test('manifest loads model_profile.js after model_presets and before background', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')
  );
  const scripts = manifest.background.scripts;
  const iPresets = scripts.indexOf('lib/model_presets.js');
  const iProfile = scripts.indexOf('lib/model_profile.js');
  const iBg = scripts.indexOf('background.js');
  assert.ok(iProfile >= 0, 'model_profile.js in background.scripts');
  assert.ok(iPresets >= 0 && iProfile > iPresets, 'after model_presets');
  assert.ok(iBg > iProfile, 'before background.js');
});

// ── Test Connection refreshes the OpenRouter models cache ─────────────────────

test('options.js testConnection sends refreshOpenRouterModels only for openrouter', () => {
  const src = fs.readFileSync(path.join(root, 'options.js'), 'utf8');
  const fn = src.slice(src.indexOf('async function testConnection'));
  const guard = fn.indexOf("if (providerId === 'openrouter')");
  const send = fn.indexOf("action: 'refreshOpenRouterModels'");
  const probe = fn.indexOf('/v1/chat/completions');
  assert.ok(guard > 0, 'openrouter guard present');
  assert.ok(send > guard, 'refresh message sits inside the openrouter guard');
  assert.ok(send < probe, 'refresh happens before the connectivity probe');
});
