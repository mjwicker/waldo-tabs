# AMO Submission Notes

Paste the relevant sections below into the "Notes for Reviewers" field when submitting
to addons.mozilla.org. Written 2026-09-04 as part of `T-DOC-CORRECT-1`. Mozilla
developer account creation and the unlisted .xpi submit stay Michael's step.

## Why this extension requests `<all_urls>`

Hibernation captures a screenshot and readable text from whichever tab is being
discarded. Agentic click/fill/read tools run on whichever page the user is looking
at. Both need to work on arbitrary sites, so `host_permissions` and the content
script `matches` are `<all_urls>`. Nothing is sent off-device unless the user
configured an AI provider, and then only the specific text or action they trigger
is sent. There is no background crawl.

## Other permissions

- **`tabs`, `storage`, `activeTab`, `scripting`**: tab hibernation, local cache of
  screenshots/summaries, and in-page click/fill.
- **`identity`**: optional Google AI (Gemini) OAuth via
  `browser.identity.launchWebAuthFlow`. Unused unless the user clicks Connect on
  that provider card.

`browser_specific_settings.gecko.data_collection_permissions.required` is `["none"]`.
No telemetry, no analytics, no first-party remote script.

## CSP / code-injection audit

- `eval()`: none in first-party code.
- Inline `<script>` tags: none. Popup, sidebar, and options load JS via `<script src>`.
- Remote script loading: none. There is no `content_security_policy` remote host
  allowlist because first-party code does not fetch remote JS.
- `innerHTML`: the only hits are in the vendored `lib/readability.min.js` (Mozilla
  Readability), operating on the local page DOM to extract readable text. Not a
  first-party assignment of untrusted remote HTML.

## Build

From the repo root (devDependency `web-ext` already in `package.json`):

```bash
npm run build
```

That runs `web-ext build --overwrite-dest` and writes an `.xpi` under
`web-ext-artifacts/`. `node_modules/`, `tests/`, and `sprint_cycles/` are excluded
via the `webExt.ignoreFiles` list in `package.json`.
