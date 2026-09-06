// sidebar.js — chat + page Q&A + approval-gated single-page actions
// Logger from lib/observability.js (loaded before this script in sidebar.html)
'use strict';

if (typeof WaldoTabsLogger === 'undefined') {
  // eslint-disable-next-line no-var
  var WaldoTabsLogger = class {
    constructor(name) { this._prefix = `[WaldoTabs:${name}]`; }
    debug(m, ...a) { console.debug(this._prefix, m, ...a); }
    info(m, ...a)  { console.log(this._prefix, m, ...a); }
    warn(m, ...a)  { console.warn(this._prefix, m, ...a); }
    error(m, ...a) { console.error(this._prefix, m, ...a); }
  };
}

const logger = new WaldoTabsLogger('sidebar');

const DEFAULT_MAX_ACTIONS_PER_TURN = 40; // cost/runaway-loop backstop, not a normal-task limit
const REPEAT_HOOK_THRESHOLD = 3; // identical tool+args this many times in a row = stuck

const transcript = document.getElementById('transcript');
const chatInput  = document.getElementById('chatInput');
const sendBtn    = document.getElementById('sendBtn');
const usePageCtx = document.getElementById('usePageCtx');
const pageCtxTitle = document.getElementById('pageCtxTitle');

// conversation history (user + assistant messages sent to the model)
let history = [];
let pageContext = null;  // { title, url, content } when toggled on

// Cached tool catalog for the current model profile (T-TABS-AR-3).
// Populated via background `getToolCatalog` — only these tools appear in the system prompt.
let toolCatalogCache = {
  tools: null,          // serialized ToolDef[]
  promptSection: null,  // preformatted Available tools section
  fetchedAt: 0,
};

// ─── DOM helpers (textContent only — no innerHTML with untrusted data) ─────────

function addMsg(role, text) {
  const el = document.createElement('div');
  el.className = `msg ${role}`;
  el.textContent = text;   // model output, page titles, URLs: always textContent
  transcript.appendChild(el);
  transcript.scrollTop = transcript.scrollHeight;
  return el;
}

function addThinking() {
  const el = document.createElement('div');
  el.className = 'thinking';
  el.textContent = 'Waldo is thinking…';
  transcript.appendChild(el);
  transcript.scrollTop = transcript.scrollHeight;
  return el;
}

function addNote(text) {
  const el = document.createElement('div');
  el.className = 'msg system-note';
  el.textContent = text;
  transcript.appendChild(el);
  transcript.scrollTop = transcript.scrollHeight;
}

// ─── Messaging to background (retry on service-worker wake race) ──────────────
// MV3 unloads the background service worker after idle time; a message sent in
// the moment it's respawning can land with nothing listening yet and reject with
// "Could not establish connection. Receiving end does not exist." That's transient
// by nature (the sendMessage call itself is what wakes the worker back up), so one
// retry after a short delay clears it instead of surfacing a dead-end error to chat.

function isTransientConnectionError(err) {
  const msg = err && err.message ? err.message : String(err);
  return /Receiving end does not exist|Could not establish connection/i.test(msg);
}

async function sendToBackground(msg) {
  try {
    return await browser.runtime.sendMessage(msg);
  } catch (err) {
    if (!isTransientConnectionError(err)) throw err;
    logger.warn('sendToBackground: retrying after transient connection error', msg.action);
    await new Promise((resolve) => setTimeout(resolve, 300));
    return await browser.runtime.sendMessage(msg);
  }
}

// ─── Provider badge ───────────────────────────────────────────────────────────

async function refreshProviderChip() {
  const settings = await sendToBackground({ action: 'getSettings' });
  const chip = document.getElementById('providerChip');
  const names = {
    openrouter: 'OpenRouter', ollama: 'Ollama', openai: 'OpenAI',
    anthropic: 'Anthropic', mistral: 'Mistral', google: 'Google AI', custom: 'Custom'
  };
  if (settings._provider) {
    chip.textContent = names[settings._provider] || settings._provider;
    chip.className = 'provider-chip connected';
  } else {
    chip.textContent = 'No AI';
    chip.className = 'provider-chip';
    addNote('No AI provider configured. Click ⚙️ to open Settings.');
  }
}

document.getElementById('settingsLink').addEventListener('click', (e) => {
  e.preventDefault();
  browser.tabs.create({ url: browser.runtime.getURL('options.html') });
});

// ─── Page context toggle ──────────────────────────────────────────────────────

usePageCtx.addEventListener('change', async () => {
  if (usePageCtx.checked) {
    pageCtxTitle.textContent = 'Loading…';
    const result = await sendToBackground({ action: 'getPageContext' });
    if (result.error) {
      pageCtxTitle.textContent = '';
      addNote(`⚠️ Could not read page: ${result.error}`);
      usePageCtx.checked = false;
      pageContext = null;
    } else {
      pageContext = result;
      pageCtxTitle.textContent = result.title || result.url || '';
      addNote(`📄 Page context loaded: "${result.title || result.url}"`);
    }
  } else {
    pageContext = null;
    pageCtxTitle.textContent = '';
    addNote('📄 Page context cleared.');
  }
});

// ─── Tool catalog (profile-gated) ─────────────────────────────────────────────

/**
 * Refresh catalog from background (resolveModelProfile + catalogFor).
 * Falls back to a static read/act list if the message fails so chat still works.
 */
async function refreshToolCatalog() {
  try {
    const resp = await sendToBackground({ action: 'getToolCatalog' });
    if (resp && !resp.error && Array.isArray(resp.tools)) {
      toolCatalogCache = {
        tools: resp.tools,
        promptSection: resp.promptSection || formatLocalCatalogSection(resp.tools),
        fetchedAt: Date.now(),
      };
      return toolCatalogCache;
    }
    logger.warn('refreshToolCatalog: bad response', resp && resp.error);
  } catch (err) {
    logger.warn('refreshToolCatalog failed', err);
  }
  // Offline / handler-missing fallback: known non-vision tools only (no screenshot)
  const fallback = [
    { id: 'list_interactive', description: 'List visible interactive elements on the current page.' },
    { id: 'read_content', description: 'Read the main readable text of the current page.' },
    { id: 'inspect_tab', description: 'Inspect current tab (title, URL, capped readable text). Same as read_content.' },
    { id: 'click', description: 'Click an interactive element by index.', parameters: { properties: { index: { type: 'integer' } } } },
    { id: 'fill', description: 'Fill an input by index.', parameters: { properties: { index: { type: 'integer' }, value: { type: 'string' } } } },
    { id: 'scroll', description: 'Scroll the page.', parameters: { properties: { direction: { type: 'string' }, pixels: { type: 'integer' } } } },
  ];
  toolCatalogCache = {
    tools: fallback,
    promptSection: formatLocalCatalogSection(fallback),
    fetchedAt: Date.now(),
  };
  return toolCatalogCache;
}

/** Local formatter when background promptSection is missing (mirrors catalog.js lightly). */
function formatLocalCatalogSection(tools) {
  if (!Array.isArray(tools) || !tools.length) {
    return 'Available tools: (none for this model turn).';
  }
  const hints = tools.map((t) => {
    const props = t.parameters && t.parameters.properties ? t.parameters.properties : null;
    if (!props || !Object.keys(props).length) return t.id;
    const parts = Object.keys(props).map((k) => {
      const s = props[k] || {};
      if (s.type === 'integer' || s.type === 'number') return `"${k}":N`;
      return `"${k}":"…"`;
    });
    return `${t.id} {${parts.join(',')}}`;
  });
  const descs = tools.map((t) => (t.description ? `${t.id}: ${t.description}` : t.id)).join('\n');
  return [`Available tools: ${hints.join(' | ')}`, descs].join('\n');
}

function getCatalogPromptSection() {
  if (toolCatalogCache.promptSection) return toolCatalogCache.promptSection;
  if (Array.isArray(toolCatalogCache.tools)) {
    return formatLocalCatalogSection(toolCatalogCache.tools);
  }
  return 'Available tools: (catalog not loaded yet).';
}

// ─── Build messages array for the model ──────────────────────────────────────

/**
 * Build chat messages. Tool list comes from toolCatalogCache (profile-gated via getToolCatalog).
 * @param {string} userText
 * @param {{ tools?: object[], promptSection?: string }|null} [catalogOverride]
 */
function buildMessages(userText, catalogOverride) {
  const catalogSection =
    (catalogOverride && catalogOverride.promptSection) ||
    (catalogOverride && Array.isArray(catalogOverride.tools)
      ? formatLocalCatalogSection(catalogOverride.tools)
      : null) ||
    getCatalogPromptSection();

  const systemParts = [
    'You are Waldo, a helpful browser assistant.',
    'When you need to read or interact with the current page, reply with a JSON tool call in a fenced code block like this:',
    '```json\n{"tool": "list_interactive"}\n```',
    'or',
    '```json\n{"tool": "click", "args": {"index": 2}}\n```',
    catalogSection,
    'If "Use this page" is off, you have NO information about the current page — not its title, URL, or content — until you call a page-read tool from the catalog above (e.g. list_interactive, read_content, or inspect_tab when available).',
    'If page context IS provided below, you already have the content; do not call read_content/inspect_tab again for the same question.',
    'For general conversation unrelated to the current page, no tool call is needed.',
    'Never guess or state a specific site name, URL, or page content you have not actually been given — say plainly that you do not know, or call the appropriate tool to find out.',
    'Only use tools listed in Available tools above — do not invent tool names.',
  ];

  if (pageContext?.content) {
    systemParts.push(
      `\n--- Current page context ---`,
      `Title: ${pageContext.title}`,
      `URL: ${pageContext.url}`,
      `Content:\n${pageContext.content.substring(0, 5000)}`
    );
  }

  const messages = [
    { role: 'system', content: systemParts.join('\n') },
    ...history,
    { role: 'user', content: userText }
  ];
  return messages;
}

// ─── Tool-call parser ─────────────────────────────────────────────────────────
// Fence fallback for Ollama / text-only (no native tool_calls). Native path
// returns { tool, args } from background chat (T-TABS-AR-4).

function extractToolCall(text) {
  if (typeof extractFencedToolCall === 'function') {
    return extractFencedToolCall(text);
  }
  // Inline fallback when registry.js is not loaded in this document
  const fenced = text && typeof text === 'string' ? text.match(/```json\s*([\s\S]*?)```/) : null;
  const jsonStr = fenced ? fenced[1].trim() : null;
  if (!jsonStr) return null;
  try {
    const parsed = JSON.parse(jsonStr);
    if (parsed && typeof parsed.tool === 'string') return parsed;
  } catch (err) {
    logger.warn('extractToolCall: fenced JSON block is not a valid tool call', err);
  }
  return null;
}

/**
 * Prefer native toolCall from chat response; fall back to fenced JSON in content.
 * @param {{ toolCall?: object, toolCalls?: object[], content?: string }} resp
 * @returns {{ tool: string, args?: object }|null}
 */
function resolveToolCallFromChatResponse(resp) {
  if (!resp || typeof resp !== 'object') return null;
  if (resp.toolCall && typeof resp.toolCall.tool === 'string') return resp.toolCall;
  if (Array.isArray(resp.toolCalls) && resp.toolCalls.length) {
    const first = resp.toolCalls[0];
    if (first && typeof first.tool === 'string') return first;
  }
  return extractToolCall(resp.content || '');
}

// ─── Approval card ────────────────────────────────────────────────────────────

function showApprovalCard(toolCall) {
  return new Promise((resolve) => {
    const card = document.createElement('div');
    card.className = 'approval-card';

    const label = document.createElement('div');
    label.className = 'label';
    label.textContent = '⚡ Waldo wants to act';

    const desc = document.createElement('div');
    desc.className = 'action-desc';
    const argsStr = toolCall.args ? JSON.stringify(toolCall.args) : '';
    desc.textContent = `${toolCall.tool}${argsStr ? ': ' + argsStr : ''}`;

    const btns = document.createElement('div');
    btns.className = 'approval-btns';

    const approve = document.createElement('button');
    approve.className = 'approve-btn';
    approve.textContent = '✓ Allow';

    const deny = document.createElement('button');
    deny.className = 'deny-btn';
    deny.textContent = '✗ Skip';

    approve.addEventListener('click', () => { card.remove(); resolve(true);  });
    deny.addEventListener('click',    () => { card.remove(); resolve(false); });

    btns.append(approve, deny);
    card.append(label, desc, btns);
    transcript.appendChild(card);
    transcript.scrollTop = transcript.scrollHeight;
  });
}

// ─── Intent plan + host pre-tools (T-TABS-AR-5) ───────────────────────────────

/**
 * Plan this turn (page-grounded / chitchat / act). Falls back if intent_router not loaded.
 * @param {string} userText
 * @returns {{ must_run: string[], tool_choice: string, intent: string }}
 */
function planThisTurn(userText) {
  if (typeof planTurn === 'function') {
    // "Mid-task" = a tool call already happened this conversation — makes a bare
    // "ok"/"yeah"/"perfect" mean "keep going" instead of "end of topic" (T-TABS: 2026-09-05).
    const midTask = history.some(
      (m) => typeof m.content === 'string' && m.content.startsWith('[called ')
    );
    return planTurn(userText, { pageContext, midTask });
  }
  return { must_run: [], tool_choice: 'auto', intent: 'general' };
}

/**
 * Whether a must_run tool may auto-execute without the Allow/Skip card.
 * Delegates to result bus approval matrix (T-TABS-AR-6); falls back if unloaded.
 * @param {string} toolId
 * @returns {boolean}
 */
function canAutoRunMustTool(toolId) {
  if (typeof canSoftAutoRun === 'function') return canSoftAutoRun(toolId);
  if (typeof requiresApproval === 'function') return !requiresApproval(toolId);
  if (typeof getTool === 'function') {
    const def = getTool(toolId);
    if (def) return !def.approval_required && def.side_effect === 'read';
  }
  return (
    toolId === 'read_content' ||
    toolId === 'inspect_tab' ||
    toolId === 'inspect_tab_screenshot' ||
    toolId === 'list_interactive'
  );
}

/**
 * Project a tool result: full/capped text for model history, short note for UI.
 * @param {string} toolId
 * @param {object|string} raw
 * @returns {{ modelMessage: string, userVisible: string|null, imageUrl?: string }}
 */
function projectToolResult(toolId, raw) {
  if (typeof dispatchToolResult === 'function') {
    return dispatchToolResult(toolId, raw);
  }
  // Fallback if result_bus not loaded
  const observation =
    (raw && typeof raw === 'object' && (raw.observation || (raw.error ? `Error: ${raw.error}` : null))) ||
    (typeof raw === 'string' ? raw : 'Done.');
  /** @type {{ modelMessage: string, userVisible: string|null, imageUrl?: string }} */
  const out = { modelMessage: String(observation), userVisible: `↳ ${observation}` };
  if (raw && typeof raw === 'object' && typeof raw.image_url === 'string' && raw.image_url) {
    out.imageUrl = raw.image_url;
  }
  return out;
}

/**
 * Whether the current catalog allows multimodal image attach for this tool.
 * Vision tools only appear when profile has image_in (T-TABS-AR-3); never attach
 * images for text-only catalogs even if the raw result carries image_url.
 * @param {string} toolId
 * @returns {boolean}
 */
function catalogAllowsImageAttach(toolId) {
  if (!toolId) return false;
  const tools = toolCatalogCache && Array.isArray(toolCatalogCache.tools)
    ? toolCatalogCache.tools
    : [];
  const def = tools.find((t) => t && t.id === toolId);
  if (!def) return false;
  if (Array.isArray(def.tags) && def.tags.includes('vision')) return true;
  return toolId === 'inspect_tab_screenshot';
}

/**
 * Build history user message content for a tool result.
 * Vision results become OpenAI-style multimodal content parts (T-TABS-INSPECT-2 / AR-4).
 * Text-only profiles: string only (shapeMessagesForProfile is a second safety net).
 *
 * @param {string} toolId
 * @param {{ modelMessage: string, imageUrl?: string }} projected
 * @returns {string|object[]}
 */
function toolResultHistoryContent(toolId, projected) {
  const text = `Tool result: ${projected.modelMessage || ''}`;
  const imageUrl = projected && projected.imageUrl;
  if (imageUrl && catalogAllowsImageAttach(toolId)) {
    return [
      { type: 'text', text },
      { type: 'image_url', image_url: { url: imageUrl } },
    ];
  }
  return text;
}

/**
 * Pure repeat-loop check: is this tool call identical to the immediately preceding
 * one(s)? A legitimate long task looks like many DISTINCT calls, so only exact
 * repeats trigger this — never penalizes real multi-step progress (2026-09-06).
 *
 * @param {{ tool: string, args?: object }} toolCall
 * @param {string|null} lastCallSignature  signature from the previous iteration
 * @param {number} repeatCount             consecutive-repeat count so far
 * @returns {{ signature: string, repeatCount: number, status: 'ok'|'hook'|'stop' }}
 */
function checkRepeatGuard(toolCall, lastCallSignature, repeatCount) {
  const signature = `${toolCall.tool}:${JSON.stringify(toolCall.args || {})}`;
  const nextCount = signature === lastCallSignature ? repeatCount + 1 : 1;
  const status =
    nextCount > REPEAT_HOOK_THRESHOLD ? 'stop' : nextCount === REPEAT_HOOK_THRESHOLD ? 'hook' : 'ok';
  return { signature, repeatCount: nextCount, status };
}

/**
 * Run host pre-tools from the intent plan; inject observations into history.
 * @param {string[]} mustRun
 * @param {number} actionCount
 * @param {number} maxActions
 * @returns {Promise<number>} updated actionCount
 */
async function runMustRunTools(mustRun, actionCount, maxActions) {
  const list = Array.isArray(mustRun) ? mustRun : [];
  let count = actionCount;
  for (const toolId of list) {
    if (count >= maxActions) break;
    if (!toolId || typeof toolId !== 'string') continue;
    if (!canAutoRunMustTool(toolId)) {
      // Act obligations are not auto-forced here — leave to model + approval card
      logger.info('runMustRunTools: skip non-auto tool', toolId);
      continue;
    }
    // Only run tools present in the current catalog when known
    if (Array.isArray(toolCatalogCache.tools) && toolCatalogCache.tools.length) {
      const allowed = toolCatalogCache.tools.some((t) => t && t.id === toolId);
      if (!allowed) {
        logger.warn('runMustRunTools: tool not in catalog', toolId);
        continue;
      }
    }

    count++;
    addNote(`↳ Running ${toolId}…`);
    let actionResult;
    try {
      actionResult = await sendToBackground({
        action: 'pageAction',
        tool: toolId,
        args: {},
      });
    } catch (err) {
      logger.warn('runMustRunTools: pageAction failed', toolId, err);
      actionResult = { error: err.message || String(err) };
    }

    // Result bus: model gets full/capped obs; user gets short system note (T-TABS-AR-6)
    // Multimodal: vision tools may attach image_url as content parts (T-TABS-INSPECT-2)
    const projected = projectToolResult(toolId, actionResult);
    if (projected.userVisible) addNote(projected.userVisible);

    history.push({
      role: 'assistant',
      content: `[called ${toolId}]`,
    });
    history.push({
      role: 'user',
      content: toolResultHistoryContent(toolId, projected),
    });
  }
  return count;
}

// ─── Main send + agentic loop ─────────────────────────────────────────────────

async function sendMessage() {
  const userText = chatInput.value.trim();
  if (!userText) return;

  chatInput.value = '';
  chatInput.style.height = 'auto';
  sendBtn.disabled = true;

  addMsg('user', userText);
  history.push({ role: 'user', content: userText });

  const thinking = addThinking();
  let actionCount = 0;
  let lastCallSignature = null;
  let repeatCount = 0;
  /** @type {{ must_run: string[], tool_choice: string, intent: string }} */
  let turnPlan = { must_run: [], tool_choice: 'auto', intent: 'general' };

  try {
    const settings = await sendToBackground({ action: 'getSettings' });
    const maxActions =
      settings && Number.isFinite(settings.maxActionsPerTurn) && settings.maxActionsPerTurn > 0
        ? settings.maxActionsPerTurn
        : DEFAULT_MAX_ACTIONS_PER_TURN;

    // Profile-gated tool list for this turn (T-TABS-AR-3)
    await refreshToolCatalog();

    // Host obligation router: page-grounded asks pre-run read_content (T-TABS-AR-5)
    turnPlan = planThisTurn(userText);
    if (turnPlan.must_run && turnPlan.must_run.length) {
      actionCount = await runMustRunTools(turnPlan.must_run, actionCount, maxActions);
    }

    const toolChoice = turnPlan.tool_choice || 'auto';
    // After host pre-tools, message history already has user + observations —
    // use history-only build (same as subsequent agentic iterations).
    const usedPreTools = actionCount > 0;

    // Agentic loop: model may request tool calls up to maxActions times
    while (actionCount <= maxActions) {
      // On first turn without pre-tools, buildMessages includes user text;
      // after pre-tools or subsequent turns, history already has observations.

      const resp = await sendToBackground({
        action: 'chat',
        messages:
          actionCount === 0 && !usedPreTools
            ? buildMessages(userText)
            : [
                { role: 'system', content: buildMessages('').find(m => m.role === 'system').content },
                ...history
              ],
        tool_choice: toolChoice,
      });

      thinking.remove();

      if (resp.error) {
        addMsg('error', `Error: ${resp.error}`);
        history.push({ role: 'assistant', content: `[Error: ${resp.error}]` });
        break;
      }

      const assistantText = resp.content || '';
      // T-TABS-AR-4: native tool_calls first; fenced JSON still works for Ollama
      const toolCall = resolveToolCallFromChatResponse(resp);

      // tool_choice none: never enter tool execution path even if model tries
      if (toolChoice === 'none') {
        if (assistantText) addMsg('assistant', assistantText);
        else addMsg('assistant', assistantText || '(empty response)');
        history.push({ role: 'assistant', content: assistantText || '' });
        break;
      }

      if (!toolCall || actionCount >= maxActions) {
        // Plain response — display and end loop
        const displayText = toolCall
          ? assistantText.replace(/```json[\s\S]*?```/, '').trim() || assistantText
          : assistantText;
        if (displayText) addMsg('assistant', displayText);
        else if (!toolCall) addMsg('assistant', assistantText || '(empty response)');
        history.push({ role: 'assistant', content: assistantText || JSON.stringify(toolCall || {}) });
        if (actionCount >= maxActions) addNote('⚠️ Action limit reached for this turn.');
        break;
      }

      // Show the prose part of the response (if any) before the approval card
      const prose = assistantText.replace(/```json[\s\S]*?```/, '').trim();
      if (prose) addMsg('assistant', prose);

      // Approval matrix (T-TABS-AR-6): read soft-auto; act keeps Allow/Skip card
      let approved = true;
      const needsApproval =
        typeof requiresApproval === 'function'
          ? requiresApproval(toolCall.tool)
          : (typeof getTool === 'function' && getTool(toolCall.tool)
            ? !!getTool(toolCall.tool).approval_required
            : true);
      if (needsApproval) {
        approved = await showApprovalCard(toolCall);
      }
      if (!approved) {
        history.push({
          role: 'assistant',
          content: assistantText || `[tool request: ${toolCall.tool}]`,
        });
        history.push({ role: 'user', content: '[User skipped that action. Continue without it.]' });
        addNote('Action skipped.');
        break;
      }

      // Loop guard: identical tool+args repeated back-to-back is the real "stuck"
      // signal — a legitimate long task looks like many DISTINCT calls, so this
      // never penalizes real multi-step progress, only true repetition (2026-09-06).
      const guard = checkRepeatGuard(toolCall, lastCallSignature, repeatCount);
      lastCallSignature = guard.signature;
      repeatCount = guard.repeatCount;

      if (guard.status === 'hook') {
        // First strike: don't execute again — tell the model plainly and give it
        // one chance to change course before actually stopping the turn.
        history.push({
          role: 'assistant',
          content: assistantText || `[called ${toolCall.tool}]`,
        });
        history.push({
          role: 'user',
          content: `[Host note] That exact action (${toolCall.tool} with the same arguments) was just attempted ${REPEAT_HOOK_THRESHOLD} times in a row with no change. Stop repeating it — try a different tool, different arguments, re-scan the page with list_interactive, or ask the user for guidance.`,
        });
        addNote(`⚠️ Repeated the same action ${REPEAT_HOOK_THRESHOLD}x — nudged the model to try something else.`);
        addThinking();
        continue;
      }

      if (guard.status === 'stop') {
        addNote(`⚠️ Still repeating the same action (${toolCall.tool}) after a warning — stopping this turn.`);
        history.push({
          role: 'assistant',
          content: assistantText || `[called ${toolCall.tool}]`,
        });
        break;
      }

      // Execute via existing pageAction flow (registry-gated)
      actionCount++;
      const actionResult = await sendToBackground({
        action: 'pageAction',
        tool: toolCall.tool,
        args: toolCall.args || {}
      });

      // Result bus: model full/capped; user short note — never dump full text as bubble
      // Multimodal: vision tools attach image parts when catalog allows (T-TABS-INSPECT-2)
      const projected = projectToolResult(toolCall.tool, actionResult);
      if (projected.userVisible) addNote(projected.userVisible);

      // Feed model projection into history and loop
      history.push({
        role: 'assistant',
        content: assistantText || `[called ${toolCall.tool}]`,
      });
      history.push({
        role: 'user',
        content: toolResultHistoryContent(toolCall.tool, projected),
      });

      // Re-show thinking for next iteration
      const t2 = addThinking();
      thinking.remove === t2.remove ? null : t2; // keep reference
    }
  } catch (err) {
    logger.error('sendMessage: unexpected error in agentic loop', err);
    thinking.remove();
    addMsg('error', `Unexpected error: ${err.message}`);
  }

  sendBtn.disabled = false;
  chatInput.focus();
}

// ─── Input events ─────────────────────────────────────────────────────────────

sendBtn.addEventListener('click', sendMessage);

chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

// Auto-resize textarea
chatInput.addEventListener('input', () => {
  chatInput.style.height = 'auto';
  chatInput.style.height = Math.min(chatInput.scrollHeight, 100) + 'px';
});

// ─── Live settings sync ───────────────────────────────────────────────────────
// The sidebar and Settings (options.html) are separate extension pages. Without this,
// a sidebar panel opened before a provider was configured would show a stale "No AI"
// badge forever, even after the user configures and connects a provider in Settings.
browser.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'local' && changes.settings) {
    await refreshProviderChip();
    // Model/provider change may flip vision → text catalog
    toolCatalogCache.fetchedAt = 0;
    try { await refreshToolCatalog(); } catch (_) { /* ignore */ }
  }
});

// ─── Init ─────────────────────────────────────────────────────────────────────

refreshProviderChip();
refreshToolCatalog().catch((err) => logger.warn('init refreshToolCatalog', err));
