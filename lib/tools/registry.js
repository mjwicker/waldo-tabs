// lib/tools/registry.js — shared agent tool definitions (T-TABS-AR-1)
// Single source for prompt catalog, execute path, and native function-calling export.
// Loaded by background scripts before background.js; also require()-able in Node tests.

'use strict';

/**
 * @typedef {Object} ToolDef
 * @property {string} id
 * @property {string} description
 * @property {object} parameters  JSON Schema object
 * @property {string[]} tags      page | read | act | vision
 * @property {'read'|'act'} side_effect
 * @property {boolean} approval_required
 */

/** @type {Record<string, ToolDef>} */
const TOOLS = {
  list_interactive: {
    id: 'list_interactive',
    description:
      'List visible interactive elements on the current page (links, buttons, inputs) with stable indices for click/fill. Also returns page title and URL.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    tags: ['page', 'read', 'act'],
    side_effect: 'read',
    approval_required: false,
  },
  read_content: {
    id: 'read_content',
    description:
      'Read the main readable text of the current page (title, URL, capped body). Use when the user asks what the page says or to summarize content. Alias: inspect_tab.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    tags: ['page', 'read'],
    side_effect: 'read',
    approval_required: false,
  },
  // T-TABS-INSPECT-1: optional LLM-facing alias → same content-script handler as read_content
  inspect_tab: {
    id: 'inspect_tab',
    description:
      'Inspect the current tab: always returns title + URL and capped Readability (or innerText) body. Same as read_content; preferred name for page-understand.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    tags: ['page', 'read'],
    side_effect: 'read',
    approval_required: false,
    alias_of: 'read_content',
  },
  // T-TABS-INSPECT-2: vision-only; catalogFor strips when profile has no image input
  inspect_tab_screenshot: {
    id: 'inspect_tab_screenshot',
    description:
      'Capture a screenshot of the visible tab (PNG data URL) for vision/multimodal models. Also returns page title and URL as text. Prefer when you need to see layout, images, or content not in the text extract.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    tags: ['page', 'read', 'vision'],
    side_effect: 'read',
    approval_required: false,
  },
  click: {
    id: 'click',
    description:
      'Click an interactive element by index from a prior list_interactive call.',
    parameters: {
      type: 'object',
      properties: {
        index: {
          type: 'integer',
          minimum: 0,
          description: 'Element index from list_interactive',
        },
      },
      required: ['index'],
      additionalProperties: false,
    },
    tags: ['page', 'act'],
    side_effect: 'act',
    approval_required: true,
  },
  fill: {
    id: 'fill',
    description:
      'Fill an input/textarea/select by index from list_interactive with the given value.',
    parameters: {
      type: 'object',
      properties: {
        index: {
          type: 'integer',
          minimum: 0,
          description: 'Element index from list_interactive',
        },
        value: {
          type: 'string',
          description: 'Text or option value to set',
        },
      },
      required: ['index', 'value'],
      additionalProperties: false,
    },
    tags: ['page', 'act'],
    side_effect: 'act',
    approval_required: true,
  },
  scroll: {
    id: 'scroll',
    description:
      'Scroll the page: either to an element by index, or by direction and pixel amount.',
    parameters: {
      type: 'object',
      properties: {
        index: {
          type: 'integer',
          minimum: 0,
          description: 'Optional element index to scroll into view',
        },
        direction: {
          type: 'string',
          enum: ['up', 'down'],
          description: 'Scroll direction when not targeting an element (default: down)',
        },
        pixels: {
          type: 'integer',
          minimum: 1,
          description: 'Pixels to scroll when using direction (default: 400)',
        },
      },
      additionalProperties: false,
    },
    tags: ['page', 'act'],
    side_effect: 'act',
    approval_required: true,
  },
};

/**
 * @param {string} id
 * @returns {ToolDef|null}
 */
function getTool(id) {
  if (!id || typeof id !== 'string') return null;
  return TOOLS[id] || null;
}

/**
 * @returns {ToolDef[]}
 */
function allTools() {
  return Object.keys(TOOLS).map((k) => TOOLS[k]);
}

/**
 * Convert registry tools to OpenAI-compatible tools[] for native function-calling.
 * @param {ToolDef[]|undefined|null} tools  defaults to allTools()
 * @returns {{ type: 'function', function: { name: string, description: string, parameters: object } }[]}
 */
function toOpenAITools(tools) {
  const list = Array.isArray(tools) ? tools : allTools();
  return list.map((t) => ({
    type: 'function',
    function: {
      name: t.id,
      description: t.description || '',
      parameters: t.parameters || { type: 'object', properties: {} },
    },
  }));
}

/**
 * Normalize tool_choice for OpenAI-compat APIs.
 * Accepts 'auto' | 'required' | 'none' (case-insensitive) or a function-forcing object.
 * Unknown / empty → 'auto'.
 * @param {*} value
 * @returns {'auto'|'required'|'none'|object}
 */
function normalizeToolChoice(value) {
  if (value == null || value === '') return 'auto';
  if (typeof value === 'string') {
    const v = value.toLowerCase().trim();
    if (v === 'auto' || v === 'required' || v === 'none') return v;
    return 'auto';
  }
  // OpenAI allows { type: 'function', function: { name } }
  if (typeof value === 'object' && value.type) return value;
  return 'auto';
}

/**
 * Parse OpenAI-compat `message.tool_calls[]` into internal `{ tool, args }` shape
 * (same as fenced JSON tool calls used by the sidebar).
 *
 * @param {object|null|undefined} message  choices[0].message
 * @returns {{ tool: string, args: object, id?: string }[]}
 */
function parseNativeToolCalls(message) {
  if (!message || typeof message !== 'object') return [];
  const calls = message.tool_calls;
  if (!Array.isArray(calls) || !calls.length) return [];

  const out = [];
  for (const tc of calls) {
    if (!tc || typeof tc !== 'object') continue;
    const fn = tc.function && typeof tc.function === 'object' ? tc.function : null;
    const name =
      (fn && typeof fn.name === 'string' && fn.name) ||
      (typeof tc.name === 'string' && tc.name) ||
      '';
    if (!name) continue;

    let args = {};
    const rawArgs = fn
      ? fn.arguments
      : tc.arguments !== undefined
        ? tc.arguments
        : undefined;
    if (typeof rawArgs === 'string') {
      try {
        args = rawArgs.trim() ? JSON.parse(rawArgs) : {};
      } catch (_) {
        args = {};
      }
    } else if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
      args = rawArgs;
    }

    const entry = {
      tool: name,
      args: args && typeof args === 'object' && !Array.isArray(args) ? args : {},
    };
    if (tc.id != null && tc.id !== '') entry.id = String(tc.id);
    out.push(entry);
  }
  return out;
}

/**
 * Fence fallback: parse ```json { "tool": "...", "args": {} } ``` from model prose.
 * Used when the provider has no native tool_calls (Ollama / text-only).
 * @param {string} text
 * @returns {{ tool: string, args?: object }|null}
 */
function extractFencedToolCall(text) {
  if (!text || typeof text !== 'string') return null;
  const fenced = text.match(/```json\s*([\s\S]*?)```/);
  const jsonStr = fenced ? fenced[1].trim() : null;
  if (!jsonStr) return null;
  try {
    const parsed = JSON.parse(jsonStr);
    if (parsed && typeof parsed.tool === 'string') return parsed;
  } catch (_) {
    /* invalid fence — not a tool call */
  }
  return null;
}

// Browser global
if (typeof globalThis !== 'undefined') {
  globalThis.WALDO_TABS_TOOLS = TOOLS;
  globalThis.getTool = getTool;
  globalThis.allTools = allTools;
  globalThis.toOpenAITools = toOpenAITools;
  globalThis.normalizeToolChoice = normalizeToolChoice;
  globalThis.parseNativeToolCalls = parseNativeToolCalls;
  globalThis.extractFencedToolCall = extractFencedToolCall;
}

// Node export (tests)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    TOOLS,
    getTool,
    allTools,
    toOpenAITools,
    normalizeToolChoice,
    parseNativeToolCalls,
    extractFencedToolCall,
  };
}
