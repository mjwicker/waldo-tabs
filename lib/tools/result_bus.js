// lib/tools/result_bus.js — dual projection of tool results + approval matrix (T-TABS-AR-6)
// Model history gets full/capped observation; user transcript gets a short system note.
// Do not treat the visible chat as the tool protocol.
// Loaded after registry.js; also require()-able in Node tests.

'use strict';

/** Max chars of observation fed into model history (safety cap). */
const MODEL_OBS_CAP = 12000;

/** How many list_interactive lines to show the user (beyond page identity). */
const LIST_USER_PREVIEW_N = 5;

/**
 * Resolve observation string from pageAction result or raw string.
 * @param {*} raw
 * @returns {string}
 */
function extractObservation(raw) {
  if (raw == null) return 'Done.';
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'object') {
    if (typeof raw.observation === 'string' && raw.observation) return raw.observation;
    if (raw.error != null) {
      const err = typeof raw.error === 'string' ? raw.error : JSON.stringify(raw.error);
      return `Error: ${err}`;
    }
  }
  try {
    return String(raw);
  } catch (_) {
    return 'Done.';
  }
}

/**
 * Cap text for model context; append marker if truncated.
 * @param {string} text
 * @param {number} [cap]
 * @returns {string}
 */
function capForModel(text, cap) {
  const limit = typeof cap === 'number' && cap > 0 ? cap : MODEL_OBS_CAP;
  const s = text == null ? '' : String(text);
  if (s.length <= limit) return s;
  return s.slice(0, limit) + `\n…[truncated ${s.length - limit} chars]`;
}

/**
 * Format char count like "2.4k chars" / "512 chars".
 * @param {number} n
 * @returns {string}
 */
function formatCharCount(n) {
  const c = Math.max(0, Number(n) || 0);
  if (c >= 1000) {
    const k = c / 1000;
    const rounded = k >= 10 ? Math.round(k) : Math.round(k * 10) / 10;
    return `${rounded}k chars`;
  }
  return `${c} chars`;
}

/**
 * Pull a short subject/title from a read_content-style observation.
 * Expects "Page: Title — url" on the first line.
 * @param {string} observation
 * @returns {string}
 */
function extractPageSubject(observation) {
  if (!observation || typeof observation !== 'string') return '';
  const first = observation.split('\n')[0] || '';
  // "Page: Title — https://..."
  const m = first.match(/^Page:\s*(.+?)(?:\s+—\s+https?:\/\/|$)/i);
  if (m) {
    let title = m[1].trim();
    // Drop trailing URL if em-dash form missed
    title = title.replace(/\s+—\s+https?:\/\/\S+$/i, '').trim();
    if (title.length > 60) title = title.slice(0, 57) + '…';
    return title;
  }
  // Fallback: first non-empty line, clipped
  const line = first.trim() || (observation.trim().split('\n')[0] || '').trim();
  if (!line) return '';
  return line.length > 60 ? line.slice(0, 57) + '…' : line;
}

/**
 * Count list_interactive element lines like "[0] button — …".
 * @param {string} observation
 * @returns {{ count: number, items: string[], pageLine: string }}
 */
function parseListInteractive(observation) {
  const text = observation || '';
  const lines = text.split('\n');
  const items = [];
  let pageLine = '';
  for (const line of lines) {
    const t = line.trim();
    if (!pageLine && /^Page:/i.test(t)) {
      pageLine = t;
      continue;
    }
    if (/^\[\d+\]/.test(t)) items.push(t);
  }
  return { count: items.length, items, pageLine };
}

/**
 * Short user-facing note for a tool result (never the full dump).
 * @param {string} toolId
 * @param {string} observation
 * @returns {string}
 */
function summarizeForUser(toolId, observation) {
  const id = toolId || 'tool';
  const obs = observation || '';

  if (/^Error:/i.test(obs.trim())) {
    const brief = obs.trim().length > 120 ? obs.trim().slice(0, 117) + '…' : obs.trim();
    return `↳ ${id} failed — ${brief}`;
  }

  // read_content and inspect_tab share the same observation shape (T-TABS-INSPECT-1)
  if (id === 'read_content' || id === 'inspect_tab') {
    const subject = extractPageSubject(obs);
    const size = formatCharCount(obs.length);
    if (subject) return `📄 Read page (${size}) — ${subject}`;
    return `📄 Read page (${size})`;
  }

  if (id === 'inspect_tab_screenshot') {
    const subject = extractPageSubject(obs);
    if (subject) return `📷 Screenshot captured — ${subject}`;
    // "Screenshot of page: Title — url" or generic
    const m = obs.match(/^Screenshot of page:\s*(.+?)(?:\s+—\s+https?:\/\/|$)/i);
    if (m) {
      let title = m[1].trim();
      if (title.length > 60) title = title.slice(0, 57) + '…';
      return `📷 Screenshot captured — ${title}`;
    }
    return '📷 Screenshot captured';
  }

  if (id === 'list_interactive') {
    const { count, items } = parseListInteractive(obs);
    if (count === 0) {
      if (/No interactive elements/i.test(obs)) {
        return '📋 Listed 0 interactive elements';
      }
      // Unknown shape — still don't dump full text
      return `📋 list_interactive (${formatCharCount(obs.length)})`;
    }
    const preview = items.slice(0, LIST_USER_PREVIEW_N).map((line) => {
      // Keep short: "[0] button — Submit"
      return line.length > 50 ? line.slice(0, 47) + '…' : line;
    });
    const more = count > LIST_USER_PREVIEW_N ? ` (+${count - LIST_USER_PREVIEW_N} more)` : '';
    return `📋 Listed ${count} interactive element${count === 1 ? '' : 's'} — ${preview.join('; ')}${more}`;
  }

  if (id === 'click') {
    // "Clicked [0]: Submit"
    const m = obs.match(/Clicked\s*\[(\d+)\](?::\s*(.*))?/i);
    if (m) {
      const label = (m[2] || '').trim();
      return label ? `✓ Clicked [${m[1]}]: ${label.slice(0, 40)}` : `✓ Clicked [${m[1]}]`;
    }
    return `✓ click — ${obs.length > 80 ? obs.slice(0, 77) + '…' : obs}`;
  }

  if (id === 'fill') {
    const m = obs.match(/Filled\s*\[(\d+)\]/i);
    if (m) return `✓ Filled [${m[1]}]`;
    return `✓ fill — ${obs.length > 80 ? obs.slice(0, 77) + '…' : obs}`;
  }

  if (id === 'scroll') {
    const short = obs.length > 80 ? obs.slice(0, 77) + '…' : obs;
    return `✓ ${short}`;
  }

  // Generic tools / future inspect_*
  const short = obs.length > 100 ? obs.slice(0, 97) + '…' : obs;
  return `↳ ${id}: ${short}`;
}

/**
 * Split a tool result into model history text vs user transcript note.
 *
 * @param {string} tool  Tool id (e.g. 'read_content')
 * @param {object|string} raw  pageAction result `{ observation }` / `{ error }` or plain string
 * @param {{ modelCap?: number }|undefined} [opts]
 * @returns {{ modelMessage: string, userVisible: string|null }}
 */
function dispatchToolResult(tool, raw, opts) {
  const toolId = typeof tool === 'string' ? tool : (tool && tool.id) || 'unknown';
  const observation = extractObservation(raw);
  const cap = opts && typeof opts.modelCap === 'number' ? opts.modelCap : MODEL_OBS_CAP;
  const modelMessage = capForModel(observation, cap);
  const userVisible = summarizeForUser(toolId, observation);
  /** @type {{ modelMessage: string, userVisible: string|null, imageUrl?: string }} */
  const out = { modelMessage, userVisible };
  // Multimodal attach payload from inspect_tab_screenshot (T-TABS-INSPECT-2)
  if (raw && typeof raw === 'object') {
    const img =
      (typeof raw.image_url === 'string' && raw.image_url) ||
      (typeof raw.imageUrl === 'string' && raw.imageUrl) ||
      null;
    if (img) out.imageUrl = img;
  }
  return out;
}

// ─── Approval matrix (align with registry side_effect / approval_required) ────

/**
 * Whether the tool requires the hard Allow/Skip approval card.
 * Read/inspect tools with approval_required:false soft-auto; act tools hard-approve.
 * Unknown tools default to requiring approval (safe).
 *
 * @param {string} toolId
 * @returns {boolean}
 */
function requiresApproval(toolId) {
  if (!toolId || typeof toolId !== 'string') return true;

  let def = null;
  // Browser global from registry.js (loaded before this script)
  if (typeof getTool === 'function') {
    def = getTool(toolId);
  } else if (typeof globalThis !== 'undefined' && typeof globalThis.getTool === 'function') {
    def = globalThis.getTool(toolId);
  }

  // Node: lazy require registry
  if (!def && typeof require === 'function') {
    try {
      const reg = require('./registry.js');
      if (reg && typeof reg.getTool === 'function') def = reg.getTool(toolId);
    } catch (_) {
      /* registry not available */
    }
  }

  if (def) return !!def.approval_required;

  // Fallback when registry missing: known read/inspect tools soft-auto
  if (
    toolId === 'read_content' ||
    toolId === 'inspect_tab' ||
    toolId === 'inspect_tab_screenshot' ||
    toolId === 'list_interactive'
  ) {
    return false;
  }
  return true;
}

/**
 * Whether a tool may run without the Allow/Skip card (soft-auto).
 * True for side_effect === 'read' && !approval_required.
 *
 * @param {string} toolId
 * @returns {boolean}
 */
function canSoftAutoRun(toolId) {
  return !requiresApproval(toolId);
}

// Browser global
if (typeof globalThis !== 'undefined') {
  globalThis.dispatchToolResult = dispatchToolResult;
  globalThis.requiresApproval = requiresApproval;
  globalThis.canSoftAutoRun = canSoftAutoRun;
  globalThis.MODEL_OBS_CAP = MODEL_OBS_CAP;
}

// Node export (tests)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    MODEL_OBS_CAP,
    LIST_USER_PREVIEW_N,
    extractObservation,
    capForModel,
    formatCharCount,
    extractPageSubject,
    parseListInteractive,
    summarizeForUser,
    dispatchToolResult,
    requiresApproval,
    canSoftAutoRun,
  };
}
