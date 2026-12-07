// lib/tools/catalog.js — profile-gated tool catalog + payload shaping (T-TABS-AR-3)
// Depends on lib/tools/registry.js (allTools / getTool) when loaded in extension order.
// Node tests: require registry first, or pass an explicit tools array to catalogFor.

'use strict';

/**
 * Tool ids that are vision/screenshot-class even if tags are missing.
 * Registered tool: inspect_tab_screenshot (T-TABS-INSPECT-2).
 */
const VISION_TOOL_IDS = ['inspect_tab_screenshot', 'screenshot', 'capture_visible_tab'];

/**
 * @param {object|null|undefined} profile
 * @returns {boolean}
 */
function profileAllowsImage(profile) {
  if (!profile || typeof profile !== 'object') return false;
  const mods = profile.input_modalities;
  if (!Array.isArray(mods)) return false;
  return mods.includes('image');
}

/**
 * @param {object} tool  ToolDef-like
 * @returns {boolean}
 */
function isVisionTool(tool) {
  if (!tool || typeof tool !== 'object') return false;
  if (Array.isArray(tool.tags) && tool.tags.includes('vision')) return true;
  const id = tool.id ? String(tool.id) : '';
  if (id && VISION_TOOL_IDS.includes(id)) return true;
  return false;
}

/**
 * Resolve the full tool list (registry default or explicit override).
 * @param {object[]|undefined|null} tools
 * @returns {object[]}
 */
function resolveToolList(tools) {
  if (Array.isArray(tools)) return tools.slice();
  if (typeof allTools === 'function') return allTools();
  if (typeof globalThis !== 'undefined' && typeof globalThis.allTools === 'function') {
    return globalThis.allTools();
  }
  // Node without globals: try module sibling require (tests)
  try {
    if (typeof require === 'function') {
      // eslint-disable-next-line global-require
      const reg = require('./registry.js');
      if (reg && typeof reg.allTools === 'function') return reg.allTools();
    }
  } catch (_) {
    /* ignore */
  }
  return [];
}

/**
 * Tools allowed for this model turn based on profile.input_modalities.
 * - No image modality → exclude tools tagged `vision` and known screenshot ids
 * - Act/read tools always included unless they are also vision-gated
 *
 * @param {object|null|undefined} profile
 * @param {object[]|undefined|null} tools  optional override (tests / custom slice)
 * @returns {object[]}
 */
function catalogFor(profile, tools) {
  const list = resolveToolList(tools);
  const allowVision = profileAllowsImage(profile);
  if (allowVision) return list;
  return list.filter((t) => !isVisionTool(t));
}

/**
 * Compact availability hint for one tool, e.g. `click {"index":N}`.
 * @param {object} tool
 * @returns {string}
 */
function formatToolAvailabilityHint(tool) {
  if (!tool || !tool.id) return '';
  const props =
    tool.parameters && typeof tool.parameters.properties === 'object'
      ? tool.parameters.properties
      : null;
  if (!props || !Object.keys(props).length) return tool.id;

  const parts = [];
  for (const key of Object.keys(props)) {
    const schema = props[key] || {};
    if (schema.type === 'integer' || schema.type === 'number') {
      parts.push(`"${key}":N`);
    } else if (schema.enum && Array.isArray(schema.enum) && schema.enum.length) {
      parts.push(`"${key}":"${schema.enum[0]}"`);
    } else {
      parts.push(`"${key}":"…"`);
    }
  }
  return `${tool.id} {${parts.join(',')}}`;
}

/**
 * System-prompt section listing only the catalog tools for this turn.
 * @param {object[]} tools
 * @returns {string}
 */
function formatCatalogPromptSection(tools) {
  const list = Array.isArray(tools) ? tools : [];
  if (!list.length) {
    return 'Available tools: (none for this model turn).';
  }
  const avail = list.map(formatToolAvailabilityHint).filter(Boolean).join(' | ');
  const descs = list
    .map((t) => {
      const d = t.description ? String(t.description) : '';
      return d ? `${t.id}: ${d}` : t.id;
    })
    .join('\n');
  return [`Available tools: ${avail}`, descs].join('\n');
}

/**
 * @param {*} part  OpenAI-style content part
 * @returns {boolean}
 */
function isImageContentPart(part) {
  if (!part || typeof part !== 'object') return false;
  const t = part.type;
  if (t === 'image_url' || t === 'image' || t === 'input_image') return true;
  // File parts (PDF etc.) are non-text payloads too; text-only completions must not get them.
  if (t === 'file' || t === 'input_file') return true;
  if (part.file || part.file_data) return true;
  // Some providers nest image under type text-less objects
  if (part.image_url || part.inline_data || part.inlineData) return true;
  return false;
}

/**
 * Strip multimodal image and file parts from a single message content value.
 * Strings pass through. Arrays lose image parts; single remaining text may collapse to string.
 * @param {*} content
 * @returns {*}
 */
function stripImagePartsFromContent(content) {
  if (content == null) return content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content;

  const kept = content.filter((p) => !isImageContentPart(p));
  if (kept.length === 0) return '';
  if (
    kept.length === 1 &&
    kept[0] &&
    kept[0].type === 'text' &&
    typeof kept[0].text === 'string'
  ) {
    return kept[0].text;
  }
  // Drop empty text leftovers after stripping
  return kept;
}

/**
 * Safety net: if profile has no image input, strip image content parts from chat messages.
 * Does not mutate the input array or message objects.
 *
 * @param {object[]} messages
 * @param {object|null|undefined} profile
 * @returns {object[]}
 */
function shapeMessagesForProfile(messages, profile) {
  if (!Array.isArray(messages)) return messages;
  if (profileAllowsImage(profile)) {
    // Return a shallow copy of the array so callers can rely on non-mutation of the list ref
    return messages.slice();
  }
  return messages.map((m) => {
    if (!m || typeof m !== 'object') return m;
    if (m.content == null || typeof m.content === 'string') return m;
    if (!Array.isArray(m.content)) return m;
    const next = stripImagePartsFromContent(m.content);
    if (next === m.content) return m;
    return Object.assign({}, m, { content: next });
  });
}

/**
 * Serialize tool defs for messaging (sidebar / tests) — plain JSON-safe objects.
 * @param {object[]} tools
 * @returns {object[]}
 */
function serializeTools(tools) {
  const list = Array.isArray(tools) ? tools : [];
  return list.map((t) => ({
    id: t.id,
    description: t.description || '',
    parameters: t.parameters || { type: 'object', properties: {} },
    tags: Array.isArray(t.tags) ? t.tags.slice() : [],
    side_effect: t.side_effect,
    approval_required: !!t.approval_required,
  }));
}

// Browser globals
if (typeof globalThis !== 'undefined') {
  globalThis.VISION_TOOL_IDS = VISION_TOOL_IDS;
  globalThis.profileAllowsImage = profileAllowsImage;
  globalThis.isVisionTool = isVisionTool;
  globalThis.catalogFor = catalogFor;
  globalThis.formatToolAvailabilityHint = formatToolAvailabilityHint;
  globalThis.formatCatalogPromptSection = formatCatalogPromptSection;
  globalThis.stripImagePartsFromContent = stripImagePartsFromContent;
  globalThis.shapeMessagesForProfile = shapeMessagesForProfile;
  globalThis.serializeTools = serializeTools;
}

// Node export (tests)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    VISION_TOOL_IDS,
    profileAllowsImage,
    isVisionTool,
    catalogFor,
    formatToolAvailabilityHint,
    formatCatalogPromptSection,
    stripImagePartsFromContent,
    shapeMessagesForProfile,
    serializeTools,
  };
}
