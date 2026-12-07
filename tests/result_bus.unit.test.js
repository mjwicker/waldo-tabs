// result_bus.unit.test.js — T-TABS-AR-6 dual projection + approval matrix
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const root = path.join(__dirname, '..');
const {
  getTool,
  allTools,
} = require(path.join(root, 'lib', 'tools', 'registry.js'));
const {
  dispatchToolResult,
  requiresApproval,
  canSoftAutoRun,
  MODEL_OBS_CAP,
  extractObservation,
  capForModel,
  formatCharCount,
  extractPageSubject,
  summarizeForUser,
} = require(path.join(root, 'lib', 'tools', 'result_bus.js'));

// ── dispatchToolResult shape ──────────────────────────────────────────────────

test('dispatchToolResult returns modelMessage + userVisible', () => {
  const raw = {
    ok: true,
    observation:
      'Page: Jobs Report — https://apnews.com/article/jobs\n\nEmployers pulled back on hiring this month.',
  };
  const out = dispatchToolResult('read_content', raw);
  assert.equal(typeof out.modelMessage, 'string');
  assert.equal(typeof out.userVisible, 'string');
  assert.ok(out.modelMessage.includes('Employers pulled back'));
  assert.ok(out.userVisible.includes('Read page'));
});

// ── read_content: model full, user short (no dump as assistant bubble) ────────

test('read_content does not put full page text in userVisible', () => {
  const body = 'Lorem ipsum dolor sit amet. '.repeat(200); // ~5.6k
  const observation = `Page: US employers still reluctant to add jobs - AP News — https://apnews.com/hub/us-news\n\n${body}`;
  const { modelMessage, userVisible } = dispatchToolResult('read_content', {
    ok: true,
    observation,
  });

  // Model gets the body
  assert.ok(modelMessage.includes('Lorem ipsum'));
  assert.ok(modelMessage.includes('Page: US employers'));
  assert.ok(modelMessage.length > 1000);

  // User gets short system note — not the full dump
  assert.ok(userVisible.startsWith('📄 Read page'), `got: ${userVisible}`);
  assert.ok(userVisible.includes('chars'), `got: ${userVisible}`);
  assert.ok(userVisible.includes('US employers') || userVisible.includes('AP News'), `got: ${userVisible}`);
  assert.ok(
    userVisible.length < 200,
    `userVisible should be short, got length ${userVisible.length}: ${userVisible}`
  );
  // Critical: full body must NOT appear as the user-facing string
  assert.ok(!userVisible.includes('Lorem ipsum dolor sit amet. Lorem'), 'must not dump full text to user');
});

test('read_content modelMessage is capped when huge', () => {
  const huge = 'x'.repeat(MODEL_OBS_CAP + 5000);
  const { modelMessage } = dispatchToolResult('read_content', huge);
  assert.ok(modelMessage.length <= MODEL_OBS_CAP + 80, `len ${modelMessage.length}`);
  assert.ok(modelMessage.includes('truncated'));
});

test('extractPageSubject parses Page: title line', () => {
  const s = extractPageSubject('Page: Hello World — https://example.com/\n\nbody');
  assert.equal(s, 'Hello World');
});

// ── list_interactive: user count/first N; model full list ─────────────────────

test('list_interactive: user sees count and first N; model gets full list', () => {
  const items = [];
  for (let i = 0; i < 12; i++) {
    items.push(`[${i}] button — Action ${i}`);
  }
  const observation =
    'Page: Example — https://example.com/\n\nInteractive elements (use index to act):\n' +
    items.join('\n');

  const { modelMessage, userVisible } = dispatchToolResult('list_interactive', {
    observation,
  });

  // Model: full list including later indices
  assert.ok(modelMessage.includes('[0] button'));
  assert.ok(modelMessage.includes('[11] button — Action 11'));
  assert.ok(modelMessage.includes('Page: Example'));

  // User: count + preview, not all 12 full lines dumped
  assert.ok(userVisible.startsWith('📋 Listed 12'), `got: ${userVisible}`);
  assert.ok(userVisible.includes('[0]'), `got: ${userVisible}`);
  assert.ok(userVisible.includes('+7 more') || userVisible.includes('more'), `got: ${userVisible}`);
  assert.ok(!userVisible.includes('[11] button — Action 11'), 'user preview should not list all items');
});

test('list_interactive with zero elements', () => {
  const observation =
    'Page: Empty — https://example.com/empty\n\nNo interactive elements found on this page.';
  const { userVisible, modelMessage } = dispatchToolResult('list_interactive', observation);
  assert.ok(userVisible.includes('0 interactive'), `got: ${userVisible}`);
  assert.ok(modelMessage.includes('No interactive elements'));
});

// ── act tools: short user notes ───────────────────────────────────────────────

test('click/fill user notes stay short', () => {
  const click = dispatchToolResult('click', { observation: 'Clicked [0]: Submit form' });
  assert.ok(click.userVisible.includes('Clicked [0]'));
  assert.ok(click.modelMessage.includes('Clicked [0]: Submit form'));

  const fill = dispatchToolResult('fill', {
    observation: 'Filled [2] with value (14 chars)',
  });
  assert.ok(fill.userVisible.includes('Filled [2]'));
  assert.ok(fill.modelMessage.includes('14 chars'));
});

// ── error path ────────────────────────────────────────────────────────────────

test('error results project to both channels without throwing', () => {
  const out = dispatchToolResult('read_content', { error: 'No active tab' });
  assert.ok(out.modelMessage.includes('No active tab'));
  assert.ok(out.userVisible.includes('failed') || out.userVisible.includes('Error'));
});

test('extractObservation handles string and object', () => {
  assert.equal(extractObservation('plain'), 'plain');
  assert.equal(extractObservation({ observation: 'obs' }), 'obs');
  assert.equal(extractObservation({ error: 'boom' }), 'Error: boom');
  assert.equal(extractObservation(null), 'Done.');
});

// ── helpers ───────────────────────────────────────────────────────────────────

test('formatCharCount', () => {
  assert.equal(formatCharCount(512), '512 chars');
  assert.equal(formatCharCount(2400), '2.4k chars');
  assert.ok(formatCharCount(10000).includes('k chars'));
});

test('capForModel leaves short text alone', () => {
  assert.equal(capForModel('hello', 100), 'hello');
});

test('summarizeForUser never returns multi-kb dumps for read_content', () => {
  const big = 'word '.repeat(3000);
  const note = summarizeForUser('read_content', `Page: Subj — https://x.com\n\n${big}`);
  assert.ok(note.length < 150, note);
});

// ── Approval matrix ───────────────────────────────────────────────────────────

test('approval matrix: read tools soft-auto; act requires hard approval', () => {
  assert.equal(requiresApproval('read_content'), false);
  assert.equal(requiresApproval('inspect_tab'), false);
  assert.equal(requiresApproval('inspect_tab_screenshot'), false);
  assert.equal(requiresApproval('list_interactive'), false);
  assert.equal(canSoftAutoRun('read_content'), true);
  assert.equal(canSoftAutoRun('inspect_tab'), true);
  assert.equal(canSoftAutoRun('inspect_tab_screenshot'), true);
  assert.equal(canSoftAutoRun('list_interactive'), true);

  assert.equal(requiresApproval('click'), true);
  assert.equal(requiresApproval('fill'), true);
  assert.equal(requiresApproval('scroll'), true);
  assert.equal(canSoftAutoRun('click'), false);
  assert.equal(canSoftAutoRun('fill'), false);
});

test('inspect_tab user summary matches read_content shape', () => {
  const raw = {
    ok: true,
    observation: 'Page: Docs — https://docs.example/\n\nSome content.',
  };
  const a = dispatchToolResult('inspect_tab', raw);
  const b = dispatchToolResult('read_content', raw);
  assert.equal(a.userVisible, b.userVisible);
  assert.match(a.userVisible, /📄 Read page/);
});

test('inspect_tab_screenshot projects short user note + imageUrl for multimodal', () => {
  const dataUrl = 'data:image/png;base64,FAKE';
  const { modelMessage, userVisible, imageUrl } = dispatchToolResult('inspect_tab_screenshot', {
    ok: true,
    observation: 'Page: Visible Tab — https://visible.example/\n\n[screenshot attached as image]',
    image_url: dataUrl,
  });
  assert.match(userVisible, /📷 Screenshot/);
  assert.ok(userVisible.includes('Visible Tab') || userVisible.includes('Screenshot'));
  assert.ok(!userVisible.includes('data:image'), 'user note must not dump data URL');
  assert.ok(modelMessage.includes('Page:'));
  assert.equal(imageUrl, dataUrl);
});

test('approval matrix aligns with registry approval_required flags', () => {
  for (const t of allTools()) {
    assert.equal(
      requiresApproval(t.id),
      !!t.approval_required,
      `${t.id}: requiresApproval should match registry`
    );
  }
  assert.equal(getTool('click').approval_required, true);
  assert.equal(getTool('read_content').approval_required, false);
});

test('unknown tools require approval (safe default)', () => {
  assert.equal(requiresApproval('delete_everything'), true);
  assert.equal(requiresApproval(''), true);
  assert.equal(requiresApproval(null), true);
});

// ── Integration-ish: simulate sidebar projection path ─────────────────────────

test('sidebar projection path: read_content never becomes assistant bubble text', () => {
  // Mimics what sidebar must NOT do: addMsg('assistant', fullObservation)
  const full =
    'Page: Gmail — https://mail.google.com/\n\n' +
    'Inbox chrome and thousands of chars of noise '.repeat(80);

  const { modelMessage, userVisible } = dispatchToolResult('read_content', {
    ok: true,
    observation: full,
  });

  // What goes to history (model)
  const historyUserContent = `Tool result: ${modelMessage}`;
  assert.ok(historyUserContent.includes('Gmail'));
  assert.ok(historyUserContent.length > 500);

  // What goes to transcript as system note (not assistant role)
  assert.ok(userVisible.startsWith('📄'));
  // Guard: userVisible must not be usable as a full-text assistant bubble substitute
  assert.ok(userVisible.length < historyUserContent.length / 5);
  assert.ok(!userVisible.includes('Inbox chrome and thousands'));
});

test('act tool still on approval_required path (flag true)', () => {
  // Contract used by sidebar: if requiresApproval(tool) → showApprovalCard
  const actTools = ['click', 'fill', 'scroll'];
  for (const id of actTools) {
    assert.equal(requiresApproval(id), true, `${id} must require Allow/Skip card`);
    assert.equal(getTool(id).side_effect, 'act');
  }
});

// ── T-TABS-AR-6 Cycle 30: dual-projection size contract + approval decisions ──
// Extends the cases above: the user line must be strictly shorter than the
// model message for every tool class, and approval decisions are exact booleans.

test('user-visible line is shorter than the model message for read and act tools', () => {
  const big = 'Page: Long Doc — https://example.com/doc\n\n' + 'observation body text '.repeat(150);
  for (const id of ['read_content', 'inspect_tab', 'inspect_tab_screenshot', 'list_interactive']) {
    const out = dispatchToolResult(id, { observation: big });
    assert.equal(out.modelMessage, big, `${id}: model keeps the full observation under the cap`);
    assert.ok(out.userVisible.length < 200, `${id}: user line short, got ${out.userVisible.length}`);
    assert.ok(out.userVisible.length < out.modelMessage.length / 10, `${id}: user line far shorter than model message`);
    assert.ok(!out.userVisible.includes('observation body text observation body text'), `${id}: no body in user line`);
  }
  const longAct = 'Clicked [3]: ' + 'x'.repeat(2000);
  const click = dispatchToolResult('click', { observation: longAct });
  assert.equal(click.modelMessage, longAct);
  assert.ok(click.userVisible.length < 80, `click user line short, got ${click.userVisible.length}`);
});

test('dispatchToolResult on an unregistered tool still yields a short user line', () => {
  const out = dispatchToolResult('delete_everything', { observation: 'z'.repeat(5000) });
  assert.equal(out.modelMessage.length, 5000);
  assert.ok(out.userVisible.length < 150, `got ${out.userVisible.length}`);
  assert.ok(out.userVisible.startsWith('↳ delete_everything'));
});

test('approval decisions are exact: read/inspect false, click/fill true, unknown true', () => {
  for (const id of ['read_content', 'inspect_tab', 'inspect_tab_screenshot', 'list_interactive']) {
    assert.strictEqual(requiresApproval(id), false, `${id} runs without a card`);
    assert.strictEqual(canSoftAutoRun(id), true, `${id} may soft-auto-run`);
  }
  for (const id of ['click', 'fill']) {
    assert.strictEqual(requiresApproval(id), true, `${id} is hard-approve`);
    assert.strictEqual(canSoftAutoRun(id), false, `${id} must never soft-auto-run`);
    assert.strictEqual(getTool(id).approval_required, true);
  }
  // Unknown or malformed ids must not slip through as allowed
  for (const id of ['delete_everything', 'Click', 'read_content ', '', null, undefined, 42]) {
    assert.strictEqual(requiresApproval(id), true, `${String(id)} must require approval`);
    assert.strictEqual(canSoftAutoRun(id), false, `${String(id)} must not soft-auto-run`);
  }
});
