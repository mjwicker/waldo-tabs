// lib/tools/intent_router.js — host intent / obligation planner (T-TABS-AR-5)
// Decides must-run pre-tools + tool_choice before the free model turn.
// Loaded by sidebar (before sidebar.js); also require()-able in Node tests.

'use strict';

/**
 * @typedef {Object} TurnPlan
 * @property {string[]} must_run     Tool ids the host should execute before free answer
 * @property {'auto'|'required'|'none'} tool_choice
 * @property {'chitchat'|'page'|'act'|'general'} intent
 */

/**
 * Pure chitchat — greetings / thanks / short social with no page or act ask.
 * @param {string} lower  lowercased trimmed text
 * @param {string} raw    original trimmed text
 * @returns {boolean}
 */
function isChitchat(lower, raw) {
  if (!lower) return true;
  // Very short pure social tokens / phrases
  const exact = new Set([
    'hi',
    'hi!',
    'hello',
    'hello!',
    'hey',
    'hey!',
    'thanks',
    'thanks!',
    'thank you',
    'thank you!',
    'thx',
    'ty',
    'ok',
    'okay',
    'ok thanks',
    'okay thanks',
    'good morning',
    'good afternoon',
    'good evening',
    'gm',
    'bye',
    'goodbye',
    'cool',
    'great',
    'perfect',
    'nice',
    'yes',
    'yeah',
    'no',
    'yep',
    'nope',
    'sure',
  ]);
  if (exact.has(lower)) return true;
  // Short greeting with optional punctuation / name fluff
  if (/^(hi|hello|hey|yo|sup)[\s,.!]*$/i.test(raw)) return true;
  if (/^(thanks|thank you|thx|ty)[\s,.!]*$/i.test(raw)) return true;
  return false;
}

/**
 * Short task-continuation nudges ("did you try yet", "go ahead", "scan again") —
 * only make sense mid-task, always mean "actually do the next step," never chitchat.
 * @param {string} lower
 * @returns {boolean}
 */
function isNudge(lower) {
  if (!lower) return false;
  const exact = new Set([
    'did you try yet',
    'did you try',
    'try again',
    'try it',
    'go ahead',
    'keep going',
    'continue',
    'do it',
    'now?',
    'now',
    'scan again',
    'run it again',
  ]);
  return exact.has(lower);
}

/**
 * Act intents — user wants DOM interaction; leave tool selection to the model.
 * @param {string} lower
 * @returns {boolean}
 */
function isActIntent(lower) {
  if (!lower) return false;
  return (
    /\bclick\b/.test(lower) ||
    /\b(fill|type\s+in|type\s+into|enter\s+text)\b/.test(lower) ||
    /\b(scroll\s+(up|down|to)|press\s+(the\s+)?button)\b/.test(lower) ||
    /\bsubmit\s+(the\s+)?(form|button)\b/.test(lower)
  );
}

/**
 * Page-grounded asks — need page text before a free answer.
 * Host should pre-run read_content (and/or force tool_choice required).
 * @param {string} lower
 * @returns {boolean}
 */
function isPageGrounded(lower) {
  if (!lower) return false;
  // Explicit read / summarize this page
  if (/\bread\s+(the\s+)?page\b/.test(lower)) return true;
  if (/\bsummarize\s+(this|the)\s+(page|tab|article|email|message)\b/.test(lower)) return true;
  if (/\bsummary\s+of\s+(this|the)\s+(page|tab|article|email)\b/.test(lower)) return true;
  // Screen / tab grounding
  if (/\bwhat('?s| is)\s+on\s+(the\s+)?screen\b/.test(lower)) return true;
  if (/\bbased\s+on\s+(this|the)\s+(tab|page|email|message)\b/.test(lower)) return true;
  if (/\b(this|the)\s+email\b/.test(lower)) return true;
  if (/\b(this|the)\s+(page|tab)\b/.test(lower)) return true;
  if (/\bcurrent\s+(page|tab)\b/.test(lower)) return true;
  if (/\bwhat\s+does\s+(this|the)\s+(page|tab|email)\s+say\b/.test(lower)) return true;
  if (/\bdraft\b/.test(lower) && /\b(page|email|tab|message|screen)\b/.test(lower)) {
    return true;
  }
  if (/\bfrom\s+(this|the)\s+(page|email|tab|message)\b/.test(lower)) return true;
  return false;
}

/**
 * Plan host pre-tools and model tool_choice for this user turn.
 *
 * @param {string} userText
 * @param {{ pageContext?: { content?: string }|null, pageContextLoaded?: boolean, midTask?: boolean }|null|undefined} [state]
 * @returns {TurnPlan}
 */
function planTurn(userText, state) {
  const raw = userText == null ? '' : String(userText).trim();
  const lower = raw.toLowerCase();
  const midTask = !!(state && state.midTask);

  // Task-continuation nudges always mean "actually take the next step now" —
  // force a real tool call instead of letting the model just narrate one
  // (2026-09-05 dogfood: "Clicking it now:" with no tool call attached).
  if (isNudge(lower)) {
    return { must_run: [], tool_choice: 'required', intent: 'continue' };
  }

  if (isChitchat(lower, raw)) {
    if (midTask) {
      // Mid-task, a bare "ok" / "yeah" / "perfect" means "keep going," not "end of
      // topic" — under tool_choice 'auto' the model was free to just chat past a
      // pending action instead of continuing it. 'required' closes that gap.
      return { must_run: [], tool_choice: 'required', intent: 'continue' };
    }
    return { must_run: [], tool_choice: 'none', intent: 'chitchat' };
  }

  const page = isPageGrounded(lower);
  const act = isActIntent(lower);

  // Page-grounded: host obligation to read before free prose (unless context already loaded).
  if (page) {
    const already =
      (state && state.pageContextLoaded === true) ||
      (state &&
        state.pageContext &&
        typeof state.pageContext === 'object' &&
        typeof state.pageContext.content === 'string' &&
        state.pageContext.content.length > 0);

    const must_run = already ? [] : ['read_content'];
    // Host pre-runs read_content when needed, then injects the observation.
    // After that the model answers in prose (and may still use tools for act follow-ups).
    // tool_choice 'required' is reserved for callers that cannot pre-run; host path uses auto.
    return {
      must_run,
      tool_choice: 'auto',
      intent: act ? 'act' : 'page',
    };
  }

  // Pure act — leave tools to the model
  if (act) {
    return { must_run: [], tool_choice: 'auto', intent: 'act' };
  }

  return { must_run: [], tool_choice: 'auto', intent: 'general' };
}

// Browser global
if (typeof globalThis !== 'undefined') {
  globalThis.planTurn = planTurn;
  globalThis.isChitchat = isChitchat;
  globalThis.isActIntent = isActIntent;
  globalThis.isPageGrounded = isPageGrounded;
  globalThis.isNudge = isNudge;
}

// Node export (tests)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    planTurn,
    isChitchat,
    isActIntent,
    isPageGrounded,
    isNudge,
  };
}
