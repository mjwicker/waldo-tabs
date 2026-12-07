// catalog.unit.test.js — T-TABS-AR-3 catalog filter + payload shaping
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const { allTools, TOOLS } = require(path.join(root, 'lib', 'tools', 'registry.js'));
const {
  catalogFor,
  profileAllowsImage,
  isVisionTool,
  formatCatalogPromptSection,
  formatToolAvailabilityHint,
  shapeMessagesForProfile,
  stripImagePartsFromContent,
  serializeTools,
  VISION_TOOL_IDS,
} = require(path.join(root, 'lib', 'tools', 'catalog.js'));
const { installBrowserMock } = require('./helpers/browserMock');
const { loadBackground, sendMessage } = require('./helpers/loadBackground');

/** Live registry vision tool (T-TABS-INSPECT-2) — also used as synthetic override. */
const SCREENSHOT_TOOL = TOOLS.inspect_tab_screenshot || {
  id: 'inspect_tab_screenshot',
  description: 'Capture a screenshot of the visible tab for multimodal models.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  tags: ['page', 'vision', 'read'],
  side_effect: 'read',
  approval_required: false,
};

const TEXT_ONLY_PROFILE = {
  input_modalities: ['text'],
  output_modalities: ['text'],
  context_length: 8192,
  native_tools: true,
  agent_depth: 2,
  source: 'heuristic',
  model_id: 'qwen/qwen3-32b',
};

const VISION_PROFILE = {
  input_modalities: ['text', 'image'],
  output_modalities: ['text'],
  context_length: 1048576,
  native_tools: true,
  agent_depth: 3,
  source: 'openrouter',
  model_id: 'meta/muse-spark-1.1',
};

// ── catalogFor ────────────────────────────────────────────────────────────────

test('catalog non-empty for normal text-only profile (current registry)', () => {
  const cat = catalogFor(TEXT_ONLY_PROFILE);
  assert.ok(Array.isArray(cat));
  assert.ok(cat.length > 0, 'catalog should include act/read tools');
  const ids = cat.map((t) => t.id);
  assert.ok(ids.includes('list_interactive'));
  assert.ok(ids.includes('read_content'));
  assert.ok(ids.includes('inspect_tab'), 'text inspect alias always available');
  assert.ok(ids.includes('click'));
  assert.ok(ids.includes('fill'));
  assert.ok(ids.includes('scroll'));
  assert.ok(!ids.includes('inspect_tab_screenshot'), 'vision tool excluded for text-only');
});

test('catalog non-empty for vision profile', () => {
  const cat = catalogFor(VISION_PROFILE);
  assert.ok(cat.length > 0);
  assert.equal(cat.length, allTools().length);
  const ids = cat.map((t) => t.id);
  assert.ok(ids.includes('inspect_tab_screenshot'), 'vision profile gets screenshot tool');
  assert.ok(ids.includes('inspect_tab'));
});

test('text-only profile excludes screenshot/vision tool ids even if registered', () => {
  // Registry already includes inspect_tab_screenshot; also test extra alias id
  const registryPlusVision = allTools().concat([
    { ...SCREENSHOT_TOOL, id: 'screenshot' },
  ]);
  const cat = catalogFor(TEXT_ONLY_PROFILE, registryPlusVision);
  const ids = cat.map((t) => t.id);
  assert.ok(!ids.includes('inspect_tab_screenshot'), 'vision tool must be filtered out');
  assert.ok(!ids.includes('screenshot'));
  // act/read still present
  assert.ok(ids.includes('list_interactive'));
  assert.ok(ids.includes('inspect_tab'));
  assert.ok(ids.includes('click'));
  assert.ok(cat.every((t) => !isVisionTool(t)));
});

test('vision profile includes vision tools when registered', () => {
  const cat = catalogFor(VISION_PROFILE, allTools());
  const ids = cat.map((t) => t.id);
  assert.ok(ids.includes('inspect_tab_screenshot'), 'vision tool allowed for image profile');
  assert.ok(ids.includes('list_interactive'));
  assert.equal(cat.length, allTools().length);
});

test('vision tag alone is enough to exclude on text-only (even unknown id)', () => {
  const weird = {
    id: 'future_vision_inspect',
    description: 'x',
    parameters: { type: 'object', properties: {} },
    tags: ['vision'],
    side_effect: 'read',
    approval_required: false,
  };
  const cat = catalogFor(TEXT_ONLY_PROFILE, [weird, TOOLS.list_interactive]);
  assert.deepEqual(
    cat.map((t) => t.id),
    ['list_interactive']
  );
});

test('VISION_TOOL_IDS cover known screenshot aliases', () => {
  assert.ok(VISION_TOOL_IDS.includes('inspect_tab_screenshot'));
  assert.ok(VISION_TOOL_IDS.includes('screenshot'));
  assert.ok(isVisionTool({ id: 'screenshot', tags: [] }));
  assert.ok(isVisionTool({ id: 'click', tags: ['vision'] }));
  assert.ok(!isVisionTool({ id: 'click', tags: ['act'] }));
});

test('profileAllowsImage reads input_modalities', () => {
  assert.equal(profileAllowsImage(TEXT_ONLY_PROFILE), false);
  assert.equal(profileAllowsImage(VISION_PROFILE), true);
  assert.equal(profileAllowsImage(null), false);
  assert.equal(profileAllowsImage({}), false);
});

// ── prompt section ────────────────────────────────────────────────────────────

test('formatCatalogPromptSection lists only provided tools', () => {
  const section = formatCatalogPromptSection([TOOLS.list_interactive, TOOLS.click]);
  assert.match(section, /Available tools:/);
  assert.match(section, /list_interactive/);
  assert.match(section, /click/);
  assert.ok(!section.includes('read_content'), 'must not list tools not in catalog');
  assert.ok(!section.includes('inspect_tab_screenshot'));
});

test('formatToolAvailabilityHint includes required-looking params', () => {
  const hint = formatToolAvailabilityHint(TOOLS.fill);
  assert.match(hint, /fill/);
  assert.match(hint, /"index"/);
  assert.match(hint, /"value"/);
});

test('formatCatalogPromptSection empty catalog', () => {
  const section = formatCatalogPromptSection([]);
  assert.match(section, /none/i);
});

// ── payload shaping ───────────────────────────────────────────────────────────

test('shapeMessagesForProfile strips image_url parts for text-only', () => {
  const messages = [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'what is on screen?' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } },
      ],
    },
  ];
  const shaped = shapeMessagesForProfile(messages, TEXT_ONLY_PROFILE);
  assert.notEqual(shaped, messages, 'returns new array');
  assert.equal(typeof shaped[0].content, 'string');
  assert.equal(shaped[0].content, 'what is on screen?');
  // original untouched
  assert.equal(messages[0].content.length, 2);
});

test('shapeMessagesForProfile keeps image parts for vision profile', () => {
  const messages = [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'describe' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } },
      ],
    },
  ];
  const shaped = shapeMessagesForProfile(messages, VISION_PROFILE);
  assert.ok(Array.isArray(shaped[0].content));
  assert.equal(shaped[0].content.length, 2);
  assert.equal(shaped[0].content[1].type, 'image_url');
});

test('stripImagePartsFromContent drops image and input_image types', () => {
  const out = stripImagePartsFromContent([
    { type: 'text', text: 'hi' },
    { type: 'image', source: {} },
    { type: 'input_image', image_url: 'x' },
  ]);
  assert.equal(out, 'hi');
});

test('shapeMessagesForProfile strips file parts for text-only, keeps them as-is for vision', () => {
  const parts = [
    { type: 'text', text: 'summarize' },
    { type: 'file', file: { filename: 'a.pdf', file_data: 'data:application/pdf;base64,AAA' } },
    { type: 'input_file', file_id: 'f1' },
  ];
  const textOut = shapeMessagesForProfile([{ role: 'user', content: parts }], TEXT_ONLY_PROFILE);
  assert.equal(textOut[0].content, 'summarize');
  const visOut = shapeMessagesForProfile([{ role: 'user', content: parts }], VISION_PROFILE);
  assert.equal(visOut[0].content.length, 3);
});

test('shapeMessagesForProfile leaves plain string content alone', () => {
  const messages = [{ role: 'user', content: 'hello' }];
  const shaped = shapeMessagesForProfile(messages, TEXT_ONLY_PROFILE);
  assert.equal(shaped[0].content, 'hello');
});

test('serializeTools is JSON-safe subset', () => {
  const s = serializeTools(allTools());
  assert.equal(s.length, allTools().length);
  for (const t of s) {
    assert.equal(typeof t.id, 'string');
    assert.ok(Array.isArray(t.tags));
    // round-trip
    JSON.stringify(t);
  }
});

// ── background getToolCatalog ─────────────────────────────────────────────────

test('getToolCatalog returns tools + promptSection for stored settings', async () => {
  const { browser } = installBrowserMock({
    local: {
      settings: {
        _provider: 'ollama',
        model: 'llama3.2',
        apiEndpoint: 'http://localhost:11434',
      },
    },
  });
  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, { action: 'getToolCatalog' });
  assert.equal(resp.error, undefined);
  assert.ok(Array.isArray(resp.tools));
  assert.ok(resp.tools.length > 0, 'catalog non-empty for normal profile');
  assert.equal(typeof resp.promptSection, 'string');
  assert.match(resp.promptSection, /Available tools:/);
  assert.ok(resp.profile);
  assert.ok(Array.isArray(resp.profile.input_modalities));
  // ollama llama3.2 is text-only heuristic — no vision tools in live registry anyway
  const ids = resp.tools.map((t) => t.id);
  assert.ok(!ids.includes('inspect_tab_screenshot'));
});

test('getToolCatalog respects force_text_only override', async () => {
  const { browser } = installBrowserMock({
    local: {
      settings: {
        _provider: 'openrouter',
        model: 'google/gemini-2.0-flash-001',
        apiEndpoint: 'https://openrouter.ai/api',
        forceTextOnly: true,
      },
    },
  });
  const ctx = loadBackground({ browser });
  await ctx._ready;

  const resp = await sendMessage(browser, { action: 'getToolCatalog' });
  assert.ok(resp.profile);
  assert.ok(!resp.profile.input_modalities.includes('image'));
  assert.ok(resp.tools.length > 0);
});

// ── manifest load order ───────────────────────────────────────────────────────

test('manifest loads catalog.js after registry and before background', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')
  );
  const scripts = manifest.background.scripts;
  const iReg = scripts.indexOf('lib/tools/registry.js');
  const iCat = scripts.indexOf('lib/tools/catalog.js');
  const iBg = scripts.indexOf('background.js');
  assert.ok(iReg >= 0, 'registry present');
  assert.ok(iCat >= 0, 'catalog present');
  assert.ok(iCat > iReg, 'catalog after registry');
  assert.ok(iBg > iCat, 'catalog before background');
});
