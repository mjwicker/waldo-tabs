// lib/model_presets.js — curated model presets (T-TABS-PRESET-1)
// Loaded by options.html; also importable in Node unit tests via vm/fs.
// Keep models/presets.json in sync when changing roles.

'use strict';

const WALDO_TABS_PRESETS = {
  agent_default: {
    provider: 'openrouter',
    model: 'qwen/qwen3-32b',
    notes:
      'Default agent model for tool-use / sidebar automation. If geo or key blocks this id, use cheap_summary or set a custom OpenRouter model id.',
  },
  vision_agent: {
    provider: 'openrouter',
    model: 'google/gemini-2.0-flash-001',
    notes:
      'Multimodal agent — page screenshots + text. Prefer when inspect_tab_screenshot is in catalog.',
  },
  cheap_summary: {
    provider: 'openrouter',
    model: 'google/gemini-2.0-flash-001',
    notes: 'Low-cost summarization / hibernate summaries.',
  },
  local_ollama: {
    provider: 'ollama',
    model: 'llama3.2',
    notes: 'Local Ollama default when offline / privacy-first.',
  },
  _meta: {
    refresh: 'Re-audit OpenRouter agent models monthly; keep agent_default tool-use capable.',
    fallback_openrouter: 'openai/gpt-4o-mini',
  },
};

function getPreset(role) {
  if (!role || role === '_meta') return null;
  return WALDO_TABS_PRESETS[role] || null;
}

function allPresetRoles() {
  return Object.keys(WALDO_TABS_PRESETS).filter((k) => k !== '_meta');
}

function agentDefaultModel() {
  const p = WALDO_TABS_PRESETS.agent_default;
  return (p && p.model) || WALDO_TABS_PRESETS._meta.fallback_openrouter;
}

// Browser global
if (typeof globalThis !== 'undefined') {
  globalThis.WALDO_TABS_PRESETS = WALDO_TABS_PRESETS;
  globalThis.getPreset = getPreset;
  globalThis.allPresetRoles = allPresetRoles;
  globalThis.agentDefaultModel = agentDefaultModel;
}

// Node export (tests)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    WALDO_TABS_PRESETS,
    getPreset,
    allPresetRoles,
    agentDefaultModel,
  };
}
