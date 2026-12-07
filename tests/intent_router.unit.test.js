// intent_router.unit.test.js — T-TABS-AR-5 host intent / obligation planner
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const {
  planTurn,
  isChitchat,
  isActIntent,
  isPageGrounded,
  isNudge,
} = require(path.join(root, 'lib', 'tools', 'intent_router.js'));

// ── planTurn: page-grounded → must_run read_content ───────────────────────────

test('Please read the page and draft… schedules read_content without model JSON', () => {
  const plan = planTurn('Please read the page and draft a reply', {});
  assert.equal(plan.intent, 'page');
  assert.deepEqual(plan.must_run, ['read_content']);
  // Host will inject the result; free prose answer after
  assert.equal(plan.tool_choice, 'auto');
});

test('summarize this page must_run read_content', () => {
  const plan = planTurn('Can you summarize this page for me?', null);
  assert.ok(plan.must_run.includes('read_content'));
  assert.equal(plan.intent, 'page');
});

test("what's on screen is page-grounded", () => {
  const plan = planTurn("what's on screen?");
  assert.deepEqual(plan.must_run, ['read_content']);
  assert.equal(plan.intent, 'page');
});

test('based on this tab schedules read_content', () => {
  const plan = planTurn('Based on this tab, what should I do next?');
  assert.ok(plan.must_run.includes('read_content'));
});

test('this email phrasing schedules read_content', () => {
  const plan = planTurn('Draft a short reply to this email');
  assert.ok(plan.must_run.includes('read_content'), JSON.stringify(plan));
  assert.equal(plan.intent, 'page');
});

test('hi does not schedule tools', () => {
  const plan = planTurn('hi');
  assert.deepEqual(plan.must_run, []);
  assert.equal(plan.tool_choice, 'none');
  assert.equal(plan.intent, 'chitchat');
});

test('thanks does not schedule tools', () => {
  const plan = planTurn('thanks');
  assert.deepEqual(plan.must_run, []);
  assert.equal(plan.tool_choice, 'none');
  assert.equal(plan.intent, 'chitchat');
});

test('hello! is chitchat with tool_choice none', () => {
  const plan = planTurn('Hello!');
  assert.equal(plan.intent, 'chitchat');
  assert.equal(plan.tool_choice, 'none');
  assert.equal(plan.must_run.length, 0);
});

// ── Act intents leave tools to the model ──────────────────────────────────────

test('click intent leaves must_run empty and tool_choice auto', () => {
  const plan = planTurn('Click the submit button');
  assert.deepEqual(plan.must_run, []);
  assert.equal(plan.tool_choice, 'auto');
  assert.equal(plan.intent, 'act');
});

test('fill / type in is act intent', () => {
  const plan = planTurn('Fill the name field with Alice');
  assert.equal(plan.intent, 'act');
  assert.deepEqual(plan.must_run, []);
  assert.equal(plan.tool_choice, 'auto');
});

test('type in is act intent', () => {
  const plan = planTurn('Type in the password field');
  assert.equal(plan.intent, 'act');
});

// ── Page + act combination ────────────────────────────────────────────────────

test('read the page then click still pre-runs read_content', () => {
  const plan = planTurn('Read the page and then click the first link');
  assert.ok(plan.must_run.includes('read_content'));
  assert.equal(plan.intent, 'act');
  assert.equal(plan.tool_choice, 'auto');
});

// ── state: page context already loaded skips must_run ─────────────────────────

test('page context already loaded skips must_run read_content', () => {
  const plan = planTurn('Summarize this page', {
    pageContext: { content: 'Already extracted body text…', title: 'Doc', url: 'https://x' },
  });
  assert.deepEqual(plan.must_run, []);
  assert.equal(plan.intent, 'page');
});

test('pageContextLoaded flag skips must_run', () => {
  const plan = planTurn('What does this page say?', { pageContextLoaded: true });
  assert.deepEqual(plan.must_run, []);
});

// ── General / default ─────────────────────────────────────────────────────────

test('general chat leaves tools auto with no must_run', () => {
  const plan = planTurn('What is the capital of France?');
  assert.deepEqual(plan.must_run, []);
  assert.equal(plan.tool_choice, 'auto');
  assert.equal(plan.intent, 'general');
});

// ── Helpers ───────────────────────────────────────────────────────────────────

test('isPageGrounded matches core dogfood phrases', () => {
  assert.equal(isPageGrounded('please read the page and draft'), true);
  assert.equal(isPageGrounded('this email looks urgent'), true);
  assert.equal(isPageGrounded("what's on screen"), true);
  assert.equal(isPageGrounded('based on this tab'), true);
  assert.equal(isPageGrounded('summarize this page'), true);
  assert.equal(isPageGrounded('hi there friend'), false);
});

test('isChitchat matches short social only', () => {
  assert.equal(isChitchat('hi', 'hi'), true);
  assert.equal(isChitchat('thanks', 'thanks'), true);
  assert.equal(isChitchat('please read the page', 'Please read the page'), false);
});

test('isActIntent detects click/fill/type in', () => {
  assert.equal(isActIntent('click the ok button'), true);
  assert.equal(isActIntent('type in my address'), true);
  assert.equal(isActIntent('summarize this page'), false);
});

// ── Browser global export ─────────────────────────────────────────────────────

test('intent_router installs planTurn on globalThis when evaluated', () => {
  const src = fs.readFileSync(path.join(root, 'lib', 'tools', 'intent_router.js'), 'utf8');
  const sandbox = { module: { exports: {} }, globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox);
  assert.equal(typeof sandbox.planTurn, 'function');
  const p = sandbox.planTurn('hi');
  assert.equal(p.intent, 'chitchat');
});

// ── sidebar.html loads intent_router ──────────────────────────────────────────

test('sidebar.html includes intent_router.js before sidebar.js', () => {
  const html = fs.readFileSync(path.join(root, 'sidebar.html'), 'utf8');
  assert.match(html, /lib\/tools\/intent_router\.js/);
  const routerIdx = html.indexOf('lib/tools/intent_router.js');
  const sidebarIdx = html.indexOf('sidebar.js');
  assert.ok(routerIdx > 0 && sidebarIdx > routerIdx, 'intent_router must load before sidebar.js');
});

// ── Integration-ish: must_run drives pageAction schedule (no model JSON) ──────

test('host must_run list for page ask is executable without model tool JSON', () => {
  // Simulates sidebar: plan → for each must_run send pageAction (mocked).
  const plan = planTurn('Please read the page and draft a polite reply');
  assert.ok(plan.must_run.length > 0, 'plan must schedule host tools');

  const pageActions = [];
  for (const toolId of plan.must_run) {
    // No fenced JSON / native tool_calls involved — host owns the schedule
    pageActions.push({ action: 'pageAction', tool: toolId, args: {} });
  }
  assert.equal(pageActions.length, 1);
  assert.equal(pageActions[0].tool, 'read_content');
  assert.equal(pageActions[0].action, 'pageAction');
});

test('chitchat produces zero pageAction schedule', () => {
  const plan = planTurn('hi');
  const pageActions = (plan.must_run || []).map((toolId) => ({
    action: 'pageAction',
    tool: toolId,
  }));
  assert.equal(pageActions.length, 0);
  assert.equal(plan.tool_choice, 'none');
});

// ── Mid-task nudges force a real tool call (2026-09-05 dogfood regression) ─────
// Bug: the model narrated actions ("Clicking it now:") without ever emitting the
// tool call, and a bare "ok"/"yeah"/"perfect" reply either got tool_choice 'none'
// (chitchat gate) or 'auto' (model free to just chat past it) — both let the agent
// stall silently until the human manually nudged it again.

test('a bare "ok" with no prior tool call is still plain chitchat (tool_choice none)', () => {
  const plan = planTurn('ok', { midTask: false });
  assert.equal(plan.tool_choice, 'none');
  assert.equal(plan.intent, 'chitchat');
});

test('a bare "ok" mid-task forces tool_choice required instead of ending the topic', () => {
  const plan = planTurn('ok', { midTask: true });
  assert.equal(plan.tool_choice, 'required');
  assert.equal(plan.intent, 'continue');
});

test('"perfect" mid-task forces tool_choice required', () => {
  const plan = planTurn('perfect', { midTask: true });
  assert.equal(plan.tool_choice, 'required');
});

test('"yeah" mid-task forces tool_choice required', () => {
  const plan = planTurn('yeah', { midTask: true });
  assert.equal(plan.tool_choice, 'required');
});

test('nudge phrases ("did you try yet", "go ahead") force required even without explicit midTask', () => {
  assert.equal(planTurn('did you try yet').tool_choice, 'required');
  assert.equal(planTurn('go ahead').tool_choice, 'required');
  assert.equal(planTurn('scan again').tool_choice, 'required');
});

test('isNudge only matches known continuation phrases, not arbitrary text', () => {
  assert.equal(isNudge('go ahead'), true);
  assert.equal(isNudge('go ahead and read the whole article please'), false);
});

// ── Catalog slice (T-TABS-AR-5): planTurn returns the tools relevant to the turn ──
// The slice is cut from the registry by default, or from state.catalog when the
// sidebar passes its profile-gated list.

const { allTools } = require(path.join(root, 'lib', 'tools', 'registry.js'));

test('read-the-page request: must_run is exactly [read_content] and the slice holds only read tools', () => {
  const plan = planTurn('please read the page', {});
  assert.deepEqual(plan.must_run, ['read_content']);
  assert.equal(plan.intent, 'page');
  assert.deepEqual(plan.catalog, ['list_interactive', 'read_content', 'inspect_tab', 'inspect_tab_screenshot']);
  for (const id of ['click', 'fill', 'scroll']) {
    assert.equal(plan.catalog.includes(id), false, `${id} must not be in a read-only slice`);
  }
});

test('plain chat ("hello"): no must_run, tool_choice none, empty catalog slice', () => {
  const plan = planTurn('hello', {});
  assert.deepEqual(plan.must_run, []);
  assert.equal(plan.tool_choice, 'none');
  assert.deepEqual(plan.catalog, []);
});

test('general question: no must_run, tool_choice auto, slice is the whole registry', () => {
  const plan = planTurn('what is a monad', {});
  assert.deepEqual(plan.must_run, []);
  assert.equal(plan.tool_choice, 'auto');
  assert.deepEqual(plan.catalog, allTools().map((t) => t.id));
});

test('act request is not auto-run: must_run stays empty, act tools are only offered in the slice', () => {
  const plan = planTurn('click the login button', {});
  assert.deepEqual(plan.must_run, []);
  assert.equal(plan.intent, 'act');
  assert.deepEqual(plan.catalog, ['list_interactive', 'click', 'fill', 'scroll']);
  // No tool in must_run may need approval (T-TABS-AR-6 still gates act tools).
  const needsApproval = allTools().filter((t) => t.approval_required).map((t) => t.id);
  assert.equal(plan.must_run.some((id) => needsApproval.includes(id)), false);
});

test('read-then-act request: must_run is read-only and stays inside the act slice', () => {
  const plan = planTurn('read the page and click submit form', {});
  assert.deepEqual(plan.must_run, ['read_content']);
  assert.equal(plan.intent, 'act');
  assert.deepEqual(plan.catalog, ['list_interactive', 'read_content', 'click', 'fill', 'scroll']);
});

test('state.catalog (profile-gated list) bounds the slice: text-only profile never sees a vision tool', () => {
  const textOnly = allTools().filter((t) => !t.tags.includes('vision'));
  const plan = planTurn('summarize this page', { catalog: textOnly });
  assert.deepEqual(plan.catalog, ['list_interactive', 'read_content', 'inspect_tab']);
  assert.equal(plan.catalog.includes('inspect_tab_screenshot'), false);
});

test('empty state.catalog yields an empty slice rather than falling back to the registry', () => {
  const plan = planTurn('what is a monad', { catalog: [] });
  assert.deepEqual(plan.catalog, []);
});

test('mid-task nudge keeps tool_choice required and offers the whole catalog', () => {
  const plan = planTurn('go ahead', { midTask: true });
  assert.equal(plan.tool_choice, 'required');
  assert.deepEqual(plan.catalog, allTools().map((t) => t.id));
});
