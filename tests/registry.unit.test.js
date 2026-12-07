// registry.unit.test.js — T-TABS-AR-1 tool registry
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const {
  getTool,
  allTools,
  toOpenAITools,
  TOOLS,
  normalizeToolChoice,
  parseNativeToolCalls,
  extractFencedToolCall,
} = require(path.join(root, 'lib', 'tools', 'registry.js'));

const EXPECTED_IDS = [
  'list_interactive',
  'read_content',
  'inspect_tab',
  'inspect_tab_screenshot',
  'click',
  'fill',
  'scroll',
];

test('registry completeness: all tools present (incl. inspect aliases)', () => {
  const tools = allTools();
  assert.equal(tools.length, EXPECTED_IDS.length, `expected ${EXPECTED_IDS.length} tools, got ${tools.length}`);
  for (const id of EXPECTED_IDS) {
    assert.ok(TOOLS[id], `missing TOOLS.${id}`);
    const t = getTool(id);
    assert.ok(t, `getTool(${id}) should return a def`);
    assert.equal(t.id, id);
  }
});

test('inspect_tab is read alias of read_content (T-TABS-INSPECT-1)', () => {
  const alias = getTool('inspect_tab');
  const primary = getTool('read_content');
  assert.ok(alias);
  assert.ok(primary);
  assert.equal(alias.side_effect, 'read');
  assert.equal(alias.approval_required, false);
  assert.ok(alias.tags.includes('page'));
  assert.ok(alias.tags.includes('read'));
  assert.ok(!alias.tags.includes('vision'));
  assert.equal(alias.alias_of, 'read_content');
  assert.deepEqual(alias.parameters, primary.parameters);
});

test('inspect_tab_screenshot is vision-tagged read tool (T-TABS-INSPECT-2)', () => {
  const shot = getTool('inspect_tab_screenshot');
  assert.ok(shot);
  assert.equal(shot.side_effect, 'read');
  assert.equal(shot.approval_required, false);
  assert.ok(shot.tags.includes('vision'));
  assert.ok(shot.tags.includes('page'));
  assert.ok(shot.tags.includes('read'));
});

test('schema shape: each tool has id, description, parameters, tags, side_effect, approval_required', () => {
  for (const t of allTools()) {
    assert.equal(typeof t.id, 'string');
    assert.ok(t.id.length > 0);
    assert.equal(typeof t.description, 'string');
    assert.ok(t.description.length > 0);

    assert.equal(typeof t.parameters, 'object');
    assert.ok(t.parameters !== null);
    assert.equal(t.parameters.type, 'object');
    assert.equal(typeof t.parameters.properties, 'object');

    assert.ok(Array.isArray(t.tags), `${t.id}.tags should be array`);
    assert.ok(t.tags.length > 0, `${t.id}.tags non-empty`);
    for (const tag of t.tags) {
      assert.ok(
        ['page', 'read', 'act', 'vision'].includes(tag),
        `${t.id} unexpected tag: ${tag}`
      );
    }

    assert.ok(
      t.side_effect === 'read' || t.side_effect === 'act',
      `${t.id}.side_effect must be read|act`
    );
    assert.equal(typeof t.approval_required, 'boolean');
  }
});

test('act tools require approval; read tools do not', () => {
  assert.equal(getTool('list_interactive').side_effect, 'read');
  assert.equal(getTool('list_interactive').approval_required, false);
  assert.equal(getTool('read_content').side_effect, 'read');
  assert.equal(getTool('read_content').approval_required, false);
  assert.equal(getTool('inspect_tab').approval_required, false);
  assert.equal(getTool('inspect_tab_screenshot').approval_required, false);
  assert.equal(getTool('click').side_effect, 'act');
  assert.equal(getTool('click').approval_required, true);
  assert.equal(getTool('fill').side_effect, 'act');
  assert.equal(getTool('fill').approval_required, true);
});

test('toOpenAITools non-empty for act tools', () => {
  const actTools = allTools().filter((t) => t.tags.includes('act') || t.side_effect === 'act');
  assert.ok(actTools.length >= 3, 'expected multiple act tools');
  const openai = toOpenAITools(actTools);
  assert.ok(openai.length > 0, 'toOpenAITools(act) should be non-empty');
  for (const entry of openai) {
    assert.equal(entry.type, 'function');
    assert.equal(typeof entry.function.name, 'string');
    assert.ok(entry.function.name.length > 0);
    assert.equal(typeof entry.function.description, 'string');
    assert.equal(typeof entry.function.parameters, 'object');
    assert.equal(entry.function.parameters.type, 'object');
  }
  const allExport = toOpenAITools();
  assert.equal(allExport.length, EXPECTED_IDS.length);
  const names = allExport.map((e) => e.function.name);
  assert.ok(names.includes('inspect_tab'));
  assert.ok(names.includes('inspect_tab_screenshot'));
  assert.ok(names.includes('read_content'));
});

test('getTool unknown returns null', () => {
  assert.equal(getTool('not_a_real_tool'), null);
  assert.equal(getTool(''), null);
  assert.equal(getTool(undefined), null);
  assert.equal(getTool(null), null);
});

// ── T-TABS-AR-4 parsers ───────────────────────────────────────────────────────

test('normalizeToolChoice accepts auto/required/none and defaults', () => {
  assert.equal(normalizeToolChoice(undefined), 'auto');
  assert.equal(normalizeToolChoice(null), 'auto');
  assert.equal(normalizeToolChoice(''), 'auto');
  assert.equal(normalizeToolChoice('auto'), 'auto');
  assert.equal(normalizeToolChoice('REQUIRED'), 'required');
  assert.equal(normalizeToolChoice('none'), 'none');
  assert.equal(normalizeToolChoice('bogus'), 'auto');
  const forced = { type: 'function', function: { name: 'click' } };
  assert.equal(normalizeToolChoice(forced), forced);
});

test('parseNativeToolCalls empty / missing → []', () => {
  assert.deepEqual(parseNativeToolCalls(null), []);
  assert.deepEqual(parseNativeToolCalls({}), []);
  assert.deepEqual(parseNativeToolCalls({ tool_calls: [] }), []);
  assert.deepEqual(parseNativeToolCalls({ tool_calls: null }), []);
});

test('parseNativeToolCalls maps function.name + arguments JSON string', () => {
  const out = parseNativeToolCalls({
    tool_calls: [
      {
        id: 'call_abc',
        type: 'function',
        function: { name: 'scroll', arguments: '{"direction":"down","pixels":400}' },
      },
    ],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].tool, 'scroll');
  assert.deepEqual(out[0].args, { direction: 'down', pixels: 400 });
  assert.equal(out[0].id, 'call_abc');
});

test('parseNativeToolCalls tolerates invalid arguments JSON as empty args', () => {
  const out = parseNativeToolCalls({
    tool_calls: [
      { function: { name: 'click', arguments: 'not-json' } },
    ],
  });
  assert.equal(out[0].tool, 'click');
  assert.deepEqual(out[0].args, {});
});

test('extractFencedToolCall reads ```json tool fence', () => {
  const text = 'Sure.\n```json\n{"tool": "read_content"}\n```\n';
  const tc = extractFencedToolCall(text);
  assert.ok(tc);
  assert.equal(tc.tool, 'read_content');
});

test('extractFencedToolCall with args', () => {
  const text = '```json\n{"tool": "fill", "args": {"index": 0, "value": "x"}}\n```';
  const tc = extractFencedToolCall(text);
  assert.equal(tc.tool, 'fill');
  assert.deepEqual(tc.args, { index: 0, value: 'x' });
});

test('extractFencedToolCall returns null without fence', () => {
  assert.equal(extractFencedToolCall('plain prose only'), null);
  assert.equal(extractFencedToolCall(''), null);
  assert.equal(extractFencedToolCall(null), null);
});

test('manifest loads registry before background.js', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')
  );
  const scripts = manifest.background.scripts;
  const iReg = scripts.indexOf('lib/tools/registry.js');
  const iBg = scripts.indexOf('background.js');
  assert.ok(iReg >= 0, 'lib/tools/registry.js in background.scripts');
  assert.ok(iBg > iReg, 'registry.js must load before background.js');
});

// ─── T-TABS-AR-1: registry is the only tool list ──────────────────────────────
test('sidebar.js keeps no second tool list: no hard-coded registry tool ids as catalog entries', () => {
  const src = fs.readFileSync(path.join(root, 'sidebar.js'), 'utf8');
  for (const id of EXPECTED_IDS) {
    assert.ok(
      !new RegExp(`\\{\\s*id:\\s*'${id}'`).test(src),
      `sidebar.js must not define a catalog entry for ${id}; use lib/tools/registry.js`
    );
  }
});

test('sidebar.html loads registry.js before sidebar.js', () => {
  const html = fs.readFileSync(path.join(root, 'sidebar.html'), 'utf8');
  const reg = html.indexOf('lib/tools/registry.js');
  const side = html.indexOf('src="sidebar.js"');
  assert.ok(reg > 0 && side > reg, 'registry.js must load before sidebar.js');
});
