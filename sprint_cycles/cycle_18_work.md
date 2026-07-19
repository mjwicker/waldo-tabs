# Cycle 18 Work State
## Project
waldo-tabs
## Repo Path
/tmp/waldo-tabs-ar2 (worktree branch grok/T-TABS-AR-2; base WaldoTabs)
## Test Command
npm test
## Cycle Dir
/tmp/waldo-tabs-ar2/sprint_cycles
## Task
T-TABS-AR-2: ModelProfile resolver + OpenRouter /models cache
## Task Type
implement
## Light Eligible
no
## Changes This Cycle
- Added `lib/model_profile.js`: `resolveModelProfile` / `resolveModelProfileAsync`, OpenRouter `/models` cache (key `openrouterModelsCache`, 24h TTL), heuristics for Ollama/Google/custom, user overrides (`forceVision` / `forceTextOnly` / `nativeTools` / `agentDepth`).
- Wired background handlers: `getModelProfile`, `refreshOpenRouterModels`; `saveSettings` best-effort refresh when `_provider === 'openrouter'`.
- Manifest + `loadBackground` load order: observability → model_presets → model_profile → background.
- Unit tests: `tests/model_profile.unit.test.js` + message-handler smoke in `messages.unit.test.js`.
## Files To Stage
- lib/model_profile.js
- background.js
- manifest.json
- tests/helpers/loadBackground.js
- tests/model_profile.unit.test.js
- tests/messages.unit.test.js
- sprint_cycles/cycle_18_work.md
## Final Test Results
npm test → **183 pass / 0 fail** (1 suite; node:test)
