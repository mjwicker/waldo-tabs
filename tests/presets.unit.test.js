// presets.unit.test.js — T-TABS-PRESET-1
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const presetsJsonPath = path.join(root, 'models', 'presets.json');
const presetsJs = require(path.join(root, 'lib', 'model_presets.js'));

test('presets.json parses and has required roles', () => {
  const raw = fs.readFileSync(presetsJsonPath, 'utf8');
  const data = JSON.parse(raw);
  for (const role of ['agent_default', 'vision_agent', 'cheap_summary', 'local_ollama']) {
    assert.ok(data[role], `missing role ${role}`);
    assert.ok(data[role].provider, `${role}.provider`);
    assert.ok(data[role].model, `${role}.model`);
  }
});

test('lib/model_presets.js matches agent_default model in JSON', () => {
  const data = JSON.parse(fs.readFileSync(presetsJsonPath, 'utf8'));
  assert.equal(presetsJs.agentDefaultModel(), data.agent_default.model);
  assert.equal(presetsJs.getPreset('agent_default').provider, data.agent_default.provider);
  assert.ok(presetsJs.allPresetRoles().includes('agent_default'));
  assert.ok(!presetsJs.allPresetRoles().includes('_meta'));
});

test('options.html openrouter default is agent_default model (not legacy llama-3.1-8b)', () => {
  const html = fs.readFileSync(path.join(root, 'options.html'), 'utf8');
  assert.ok(html.includes('id="modelPreset"'));
  assert.ok(html.includes('lib/model_presets.js'));
  assert.ok(!html.includes('meta-llama/llama-3.1-8b-instruct'));
  const agent = presetsJs.agentDefaultModel();
  assert.ok(
    html.includes(`value="${agent}"`),
    `options.html should default openrouter model to ${agent}`
  );
});

test('manifest loads model_presets before background', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const scripts = manifest.background.scripts;
  const iPresets = scripts.indexOf('lib/model_presets.js');
  const iBg = scripts.indexOf('background.js');
  assert.ok(iPresets >= 0, 'model_presets.js in background scripts');
  assert.ok(iBg > iPresets, 'model_presets.js before background.js');
});
