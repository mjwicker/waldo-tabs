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
      'Read the main readable text of the current page (title, URL, body). Use when the user asks what the page says or to summarize content.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    tags: ['page', 'read'],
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

// Browser global
if (typeof globalThis !== 'undefined') {
  globalThis.WALDO_TABS_TOOLS = TOOLS;
  globalThis.getTool = getTool;
  globalThis.allTools = allTools;
  globalThis.toOpenAITools = toOpenAITools;
}

// Node export (tests)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    TOOLS,
    getTool,
    allTools,
    toOpenAITools,
  };
}
