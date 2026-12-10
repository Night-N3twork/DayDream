# Lightspeed Helper evasion hardening — Daydream + Space design

Date: 2026-12-10
Source brief: `docs/evasion-handoff-2026-12-09.md` (Lightspeed Helper
`1.5.4.1796327826` detector model, technique catalog T1–T14, hard checklist
§7.2, audit script §7.1).
Scope: root Daydream codebase (this repo) and `Space-v2/`.
Explicitly out of scope: native extension runs; the user tests final artifacts
against their own flag tools.

## 1. Goal and success criteria

Both projects conform to the handoff's hard checklist for the Lightspeed
Helper content detector, verified statically:

1. A static Lightspeed audit gate runs in each repo's test suite over built
   `dist/` output, mirroring §7.1's regexes and §7.2's rules.
2. Zero hits on tier-1 surfaces in served output: framework URL patterns,
   framework globals/attributes, storage-key prefixes, `data:`/`blob:`/
   `?url=`-style iframes, and the history-stash object-literal regex (T11).
3. baremux-relevant literals (`wisp:`, `libcurl…transport`, `setTransport(`)
   in served output are reduced to the documented reserved-contract budget
   (§4 below); everything else is renamed at build time.
4. Non-browser User-Agents receive a static educational decoy from each
   project's own server (T1/T2); browser UAs are unchanged.
5. The handoff doc is committed at `docs/evasion-handoff-2026-12-09.md`
   unchanged.

"Conform" means the static audit gate passes with only allowlisted,
counted exceptions. It does not claim a native no-flags verdict.

## 2. Observed current state (facts this design relies on)

- Both projects already run a seeded, fail-closed, AST-based identity
  transform over final build output (`srv/vite/production-obfuscation.ts`;
  `Space-v2/srv/vite/production-obfuscation.ts`), with a sequential barrier,
  collision-checked deterministic map, no rename maps emitted, and a final
  `assertProductionTree` gate. This is the extension point; no parallel
  obfuscation system is added.
- Settings are not localStorage in either app: root Daydream uses the TFS
  file-backed `SettingsAPI` (`/data/settings.json`); Space uses localforage
  (IndexedDB, instance `space-settings`). The Helper's storage detector reads
  `localStorage`, so the storage-key surface is already nearly clean.
  Renames below are still required because the *string literals* land in
  served chunks, and §8 of the handoff lists "script URLs and contents" as
  detector input.
- Measured string hits in current root build output (`dist/app/`):
  `wisp:` ×19 (libcurl Emscripten glue export `wisp:{wisp_connections,…}`,
  `wisp:changed` event, `wisp:encoded` settings key, wisp settings key
  `"wisp"`), plus `wisp` in `sw.js`. `wisp:` and `libcurl…transport` are
  baremux code patterns; two transport matches can reach the detector's
  `detected` threshold, and baremux is tier 1 (instant flag).
- Space-v2 current build output: `wisp:` in
  `assets/runtime-*.js` (`transportOptions(){…{wisp:…}}`), `libcurl` as the
  default `transports` value, and chunk names `main-*`, `vendor-react-*`,
  `vendor-motion-*`, `vendor-lucide-*`, `vendor-utils-*`, `ads-*`,
  `useLocalStorage-*`, `rolldown-runtime-*`. `/assets/main-*.js` is a Fern
  source pattern and §7.2 forbids it.
- Top-document hygiene is already good in both: opaque entry assets, no proxy
  vocabulary in title/meta, minimal inline code (root's gtag fallback uses
  `atob` once, far below the advancedObfuscation threshold of 8).
- `wispUrl` in `wispUrl`-as-property/identifier form matches no listed
  detector regex (`wisp` patterns all require the colon); boundary uses may
  keep it.

## 3. Change set — shared mechanism (both repos)

### 3.1 Owned-identity extension

Add a `LIGHTSPEED_NAMES` export to each project's `production-obfuscation.ts`
and merge it into `createProductionMap` alongside `INTERNAL_NAMES` /
`DOM_NAMES`:

- Root: `'wisp'`, `'wisp:encoded'`, `'wisp:changed'`, plus the libcurl glue
  export property names (`wisp`, `wisp_connections`, `WispConnection`,
  `WispWebSocket`) **if and only if** the ownership audit (§3.5) proves they
  are consumed only inside the build graph; the transform's existing
  fail-closed checks (computed keys, interpolated templates, `Function`/`eval`
  consumers) reject unsupported cases before any write.
- Space: the same list, adapted to its own runtime (`wisp` settings key,
  transport option keys).
- `wispUrl` is **not** renamed in either project: it appears on the Terbium
  bridge API (`parent.tb.proxy.wispUrl`) that both projects read cross-frame
  (§3.3), and it matches no listed detector regex (the `wisp` patterns all
  require the colon), so renaming it buys nothing and risks the bridge.
- The rename applies to build output only; source stays readable. The
  existing ordering guarantees hold: the transform runs in the post-closeBundle
  barrier after terser (which constant-folds anti-reconstruction splices), and
  before the final assertion gate.

### 3.2 Storage-key migration

Each project ships a one-time boot migration: if the renamed key is absent and
the legacy key (`wisp`, `wisp:encoded`) is present, copy then delete the
legacy entries. The legacy key names must not appear as plain literals in
served output, so the migration constructs them non-literally (for example
`atob('…')`); this survives terser because the transform stage runs after it
and the migration is written against the *post-transform* names. Space's
storage is localforage and root's is the TFS-backed `SettingsAPI`, so each
migration uses that project's own storage facade. Existing users keep their
selected wisp endpoint; a fresh profile is unaffected.

### 3.3 Reserved external contracts (allowlist with budget)

These names cross project/realm boundaries and cannot be renamed
independently because the two projects build with different seeds:

- `setTransport` / `setTransports` — Scramjet controller public contract and
  Space's runtime `local` API surface consumed through the universal bridge.
- `transportVar` — Space runtime `local` Pick surface.
- `wispUrl` on `parent.tb.proxy.*` — Terbium bridge API that Space's
  `src/terbium` boot path reads cross-frame (`wispUrl` contains no `wisp:`
  substring, so it is not itself a baremux code-pattern hit; it is reserved
  for compatibility, not detector, reasons).
- The `space-bootstrap-v1` protocol field names (`buildId`, `wispUrl`,
  `workerOwned`) — Space-internal but protocol-pinned.

The audit gate (§5) carries this allowlist explicitly and counts occurrences.
Budget: at most one distinct baremux code-pattern kind per served document;
zero for every other detector pattern outside the allowlist.

### 3.4 Static audit gate

New test files (root: `tests/lightspeed-evasion.test.ts`; Space:
`tests/lightspeed-evasion.test.ts`) plus a small shared-per-repo pattern
module implementing §7.1's exact regex sets (Fern source/inline, Scramjet,
baremux, Rammerhead, UV, storage prefixes, globals-of-interest) and §7.2's
structural rules:

- Walk built `dist/` output; classify top-document HTML, inline scripts,
  linked same-origin script contents, iframe URLs.
- Assert: zero tier-1 URL/global/attribute/storage-prefix hits; zero
  history-stash regex matches (T11 rule); advancedObfuscation counters below
  §7.2 thresholds (`_0x` vars, `atob`/`btoa`, `eval`, `new Function`,
  `\xNN`, `location.href =`, `String.fromCharCode`); no `data:`/`blob:`
  iframes; no iframe URLs containing `?url=|site=|target=|destination=`;
  unique non-CDN external domains per top document under 8.
- Reserved-contract occurrences are allowed but counted and asserted against
  the §3.3 budget, so regressions fail loudly instead of silently growing.
- Tests skip with a clear message when `dist/` is absent; CI/build jobs run
  them after a real build. A fixture-based unit test covers the transform and
  migration logic without requiring a build.

### 3.5 Ownership audit (precondition per renamed name)

Before a name is enabled in `LIGHTSPEED_NAMES`, a documented audit step
checks every consumer of that name across the served graph (chunks, worker,
SVG bootloader, bridge adapters, Emscripten glue): every consumer must be in
the transformed file set and every access must be a statically visible
identifier/string-literal — no computed/dynamic access, no cross-seed
consumer. A name that fails any check moves to the §3.3 reserved allowlist
instead of being renamed. The audit result is recorded in the implementation
plan as it proceeds, name by name.

## 4. Change set — Daydream (root)

1. `LIGHTSPEED_NAMES` in `srv/vite/production-obfuscation.ts` (§3.1) with the
   ownership audit for the libcurl glue exports; migration shim wired into
   the proxy boot path (`src/apis/proxy.ts`) against the TFS settings facade.
2. UA-gated decoy (T1/T2): a Fastify hook in `srv/router.ts` that branches
   on User-Agent: a UA containing `Mozilla/` is served normally (this is the
   handoff's observed T1 behavior — curl with full browser `Accept` headers
   still receives the decoy); every other UA receives a static educational
   decoy page. The decoy is a new self-contained asset
   (newtab-free, no app code) with internally consistent education metadata —
   title, description, keywords, `og:*`, `twitter:*`, JSON-LD
   `LearningResource` (T2). The decoy content differs from Space's decoy so
   the two sites do not share a fingerprint (T7).
3. advancedNetwork hygiene stays verified-by-gate: current GTM setup (two
   Google preconnects, one gtag script) is under the domain budget; the gate
   proves it and watches for regressions (ad iframes with `url=` parameters
   are the known false-positive source, §5.2 of the handoff).

## 5. Change set — Space-v2

1. Chunk-group names in `vite.config.ts` (`main`, `vendor-react`,
   `vendor-motion`, `vendor-lucide`, `vendor-utils`, `ads`,
   `useLocalStorage`) → seeded opaque lowercase alphanumeric tokens via the
   existing seed machinery (T4). Entry chunk name included, removing the
   `/assets/main-*.js` Fern pattern. `rolldown-runtime` chunk naming follows
   the same treatment if it is addressable from config; otherwise it is
   renamed in `finalize.ts` alongside final asset addressing.
2. `LIGHTSPEED_NAMES` in `Space-v2/srv/vite/production-obfuscation.ts`
   (§3.1) covering the `wisp`/`wisp:` literals observed in
   `assets/runtime-*.js` and the `libcurl` default-transport value; migration
   shim against the localforage facade. `wispUrl` stays reserved (§3.1).
3. UA-gated decoy (T1/T2) in `Space-v2/srv/router.ts`, same mechanism as §4.2,
   distinct decoy content.
4. Bridge-boundary names reserved per §3.3.

## 6. Testing and verification

- TDD per repo conventions: audit-gate fixtures and migration tests are
  observed failing first, then pass. Focused suites for the new map entries
  reuse the existing `production-obfuscation.test.ts` fixture style.
- Full unit suites for both projects must stay at current pass rates (root
  741+ passing; Space 337 passing with the two known pre-existing
  `imported-games.test.ts` failures unrelated to this work).
- Production builds for both projects complete with the existing
  final-identity assertion gates plus the new audit gate green.
- Final static marker inventory re-run, extended with the new
  `LIGHTSPEED_NAMES` entries: target zero occurrences in served output
  outside the §3.3 allowlist.
- No native extension runs and no vendor claims; the user validates with
  their flag tools. The spec's evidence claims stop at static conformance.

## 7. Risks and mitigations

- **Build-order fragility**: the transform must stay after terser's
  constant-folding and the scrub stage; existing sequential-barrier comments
  document why. New map entries ride the same barrier; the fail-closed
  fixture tests catch ordering regressions.
- **Rename collisions with dynamic consumers**: Emscripten glue or bridge
  code may read renamed properties dynamically. Mitigation: the existing
  fail-closed checks reject unsupported constructions before write; the
  ownership audit runs before enabling each name, and any name that fails
  audit moves to the reserved allowlist instead of being forced.
- **Migration data loss**: migration is copy-then-delete, runs once, and is
  covered by tests for both storage facades (absent/new/legacy-present
  cases).
- **Decoy/served divergence**: UA-gating means scanners see different bytes
  than browsers; metadata consistency rules (T2) are asserted in the decoy
  unit tests.
- **Detector evolution**: the handoff pins Helper `1.5.4.1796327826`; the
  audit gate encodes that version's patterns and is the single place to
  update when the user's flag tools report drift.
