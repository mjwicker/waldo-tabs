# Cycle 17 Work State
## Project
waldo-tabs
## Repo Path
/home/michaelwicker/Documents/Waldo/WaldoTabs
## Test Command
npm test
## Cycle Dir
/home/michaelwicker/Documents/Waldo/WaldoTabs/sprint_cycles
## Task
T-TABS-AR-1: Tool registry
## Task Type
implement
## Light Eligible
no
## Changes This Cycle
- Added `lib/tools/registry.js` with 5 tools (`list_interactive`, `read_content`, `click`, `fill`, `scroll`): id, description, JSON Schema parameters, tags, side_effect, approval_required; exports `getTool`, `allTools`, `toOpenAITools` (browser global + Node module.exports).
- Refactored `background.js` pageAction to resolve tools via registry only; unknown id → `{ error: 'unknown_tool', tool }`; known tools still execute via content.js `_waldoTabsAction`.
- Manifest: load `lib/tools/registry.js` after model_presets, before background.js.
- Test harness `loadBackground.js` loads registry before background to mirror extension order.
- Unit tests: `tests/registry.unit.test.js` + pageAction unknown_tool case in `tests/chat.unit.test.js`.
## Files To Stage
- lib/tools/registry.js
- background.js
- manifest.json
- tests/helpers/loadBackground.js
- tests/registry.unit.test.js
- tests/chat.unit.test.js
- sprint_cycles/cycle_17_work.md
## Final Test Results
npm test — 165 pass, 0 fail (duration ~1.2s)
