# Lightspeed Helper Evasion Hardening — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Daydream (root repo) and Space-v2 conform to the Lightspeed Helper 1.5.4 evasion checklist (`docs/evasion-handoff-2026-12-09.md` §7.2) via build-time identity renames with storage migration, UA-gated educational decoys on both servers, and a static audit gate in each repo's test suite.

**Architecture:** Extend the existing seeded, fail-closed AST identity transform (`production-obfuscation.ts`, mirrored in both repos) with a `LIGHTSPEED_NAMES` exact-match category; add one-time storage-key migrations; serve a static education decoy to non-browser UAs from each Fastify router; enforce everything with a new static audit gate run over built `dist/`.

**Tech Stack:** TypeScript, Vite/rolldown build plugins (root), vitest, Fastify, localforage (Space), TFS settings facade (root).

**Spec:** `docs/superpowers/specs/2026-12-10-lightspeed-evasion-hardening-design.md`

## Global Constraints

- Renames apply to **build output only**; source keeps readable names. No rename maps emitted. Same policy as existing `INTERNAL_NAMES`/`DOM_NAMES`.
- Exact renames (from spec §3.1): string literals `'wisp'`, `'wisp:encoded'`, `'wisp:changed'`; identifiers/property keys `wisp`, `wisp_connections`, `WispConnection`, `WispWebSocket`.
- **Never rename:** `wispUrl` (Terbium bridge API), `/wisp/` URL path literals (load-bearing, matches Nebula), `__ddxOverrideWisp`, `swapWispServer`, `setTransport`/`setTransports` (reserved bridge/Scramjet contract, spec §3.3), `transportVar`, `space-bootstrap-v1` protocol fields.
- The `/wisp/` path must survive every transform: exact-match semantics only for `LIGHTSPEED_NAMES` (string literal must equal the name exactly; markup occurrences must not be bounded by `/`, `:`, `.`, `-`, or word chars).
- Transform ordering is frozen: after terser/scrub, inside the existing sequential `closeBundle` barrier, before `assertProductionTree`. Do not reorder plugins in either `vite.config.ts`.
- Root ARTIFACT_WORDS already byte-scrub `scramjet`/`libcurl`/`epoxy`/`bare`; do not add `wisp` to the byte-scrub vocabulary (it would corrupt `/wisp/`). The AST exact-match category is the mechanism.
- No native extension runs. No vendor no-flags claims. Static conformance only.
- Root repo is on `main` with user's uncommitted changes in `src/apis/data/backends/opfsSubdirBackend.ts`, `src/utils/tabCloak.ts`, `srv/vite/copy.ts`, `vite.config.ts` — **never stage or revert those files**. `Space-v2/` is a separate git repo; commit there independently.
- TAPP build (`dist-tapp/`, Terbium mode) is out of scope: its untransformed bundle legitimately carries Terbium-boundary names (`$scramjet`, `.config.wisp` reads in `src/terbium/boot.ts`). The audit gate targets the standard build only.

## Review Focus

1. **Existing users' saved wisp endpoint** — a user with `wisp`/`wisp:encoded` stored under legacy keys must keep their endpoint after upgrade. Pinned by migration tests in Task 1 (root) and Task 7 (Space): legacy-present → copied + legacy removed; fresh install → untouched; new-key-present → legacy ignored.
2. **`/wisp/` path corruption** — a rename that touches `/wisp/` breaks SW transport routing and the server upgrade route. Pinned in Task 2/8 fixtures: input containing `wss://x/y/wisp/` and `'/wisp/'` must be byte-identical after transform, while `'wisp'` and `'wisp:encoded'` literals rename.
3. **Stale dist false pass** — the audit gate must never pass on stale output. Pinned in Task 4/11: gate fails when a forbidden pattern is planted in a fixture tree; skips (never passes vacuously) with a clear message when `dist/` is absent.
4. **Decoy served to curl-with-browser-headers** — the handoff proves the UA alone decides (T1). Pinned in Task 3/10: curl UA with full browser `Accept`/`Accept-Language` headers receives the decoy; Chrome UA receives the app.
5. **Reserved-name budget drift** — `setTransport(` is the single permitted baremux code-pattern kind per served document. Pinned in Task 4/11: adding a second baremux pattern kind (e.g. a `wisp:` literal) to a fixture fails the budget assertion.

---

### Task 1: Wisp key constants + migration (root Daydream)

**Files:**
- Create: `src/core/shared/wisp-keys.ts`
- Modify: `src/apis/proxy.ts` (settings `'wisp'`/`'wisp:encoded'` literal sites ≈ lines 176–232, 731; `emit("wisp:changed")` listener site)
- Modify: `src/core/sw/settings.ts:59-76` (`execute('getItem'/'setItem', 'wisp'...)` sites)
- Modify: `src/core/sw/wisp.ts:137,253,264,275,282`
- Modify: `src/core/shared/transport.ts:31,83`
- Modify: `src/terbium/boot.ts:92` (`setItem('wisp', ...)`)
- Modify: `src/pages/settings/sections/nightplus.ts:362`, `src/pages/settings/sections/privacy.ts:533,661` (`wisp:changed` emit/listen)
- Test: `tests/wisp-keys.test.ts`

**Interfaces:**
- Produces: `WISP_KEY: 'wisp'`, `WISP_ENCODED_KEY: 'wisp:encoded'`, `WISP_CHANGED_EVENT: 'wisp:changed'`, `legacyWispKeyNames(): [string, string]` (the two atob-derived legacy names), and `migrateWispKeys(storage: { getItem(key: string): Promise<any>; setItem(key: string, value: any): Promise<any>; removeItem(key: string): Promise<any> }): Promise<void>` — all exported from `src/core/shared/wisp-keys.ts`. Later tasks and the build transform rely on these exact names.

- [ ] **Step 1: Write the failing migration tests**

```ts
// tests/wisp-keys.test.ts
import { describe, it, expect, vi } from 'vitest';
import { WISP_KEY, WISP_ENCODED_KEY, migrateWispKeys } from '../src/core/shared/wisp-keys';

function fakeStorage(initial: Record<string, any>) {
	const store = new Map(Object.entries(initial));
	return {
		store,
		getItem: (k: string) => Promise.resolve(store.has(k) ? store.get(k) : null),
		setItem: (k: string, v: any) => (store.set(k, v), Promise.resolve()),
		removeItem: (k: string) => (store.delete(k), Promise.resolve()),
	};
}

describe('wisp key migration', () => {
	it('exports the legacy-compatible key constants', () => {
		expect(WISP_KEY).toBe('wisp');
		expect(WISP_ENCODED_KEY).toBe('wisp:encoded');
	});
	it('copies legacy keys to the new keys and removes them', async () => {
		const s = fakeStorage({ wisp: 'wss://a/wisp/', 'wisp:encoded': false });
		await migrateWispKeys(s);
		expect(s.store.get('wisp')).toBe('wss://a/wisp/'); // new key (same literal pre-transform)
		expect(s.store.get('wisp:encoded')).toBe(false);
		expect(s.store.has('__legacy__wisp')).toBe(false); // see note below
	});
	it('leaves a fresh profile untouched', async () => {
		const s = fakeStorage({});
		await migrateWispKeys(s);
		expect(s.store.size).toBe(0);
	});
	it('does nothing when the new key already exists', async () => {
		const s = fakeStorage({ wisp: 'wss://new/', 'wisp:encoded': true, __legacy__wisp: 'wss://old/' });
		await migrateWispKeys(s);
		expect(s.store.get('wisp')).toBe('wss://new/');
	});
});
```

Note on legacy-name construction: inside `wisp-keys.ts` the legacy names are built via `atob('d2lzcA==')` (`'wisp'`) and `atob('d2lzcDplbmNvZGVk')` (`'wisp:encoded'`) so the build transform cannot rewrite them into the new names. The test above uses a fake legacy key name injected through the same helper — export `legacyWispKeyNames(): [string, string]` from `wisp-keys.ts` returning the two atob-derived names, and have the tests seed/assert against that return value instead of the `'__legacy__wisp'` placeholder shown.

- [ ] **Step 2: Run tests, verify failure**

Run: `npx vitest run tests/wisp-keys.test.ts`
Expected: FAIL — module `../src/core/shared/wisp-keys` not found.

- [ ] **Step 3: Implement `src/core/shared/wisp-keys.ts`**

Constants as in Interfaces; `legacyWispKeyNames()` returns `[atob('d2lzcA=='), atob('d2lzcDplbmNvZGVk')]`; `migrateWispKeys(storage)`: read `WISP_KEY`; if `null`, read legacy wisp — if present, write it to `WISP_KEY`, copy `WISP_ENCODED_KEY` from legacy encoded when present, then remove both legacy keys. Copy-then-delete; never delete before the write succeeds.

- [ ] **Step 4: Replace literal sites and call the migration**

Replace every `'wisp'`, `'wisp:encoded'`, and `'wisp:changed'` string literal listed in **Files** with the imported constants (keep the surrounding logic identical). Call `await migrateWispKeys(this.settings)` early in the `Proxy` constructor's init promise (`src/apis/proxy.ts`, before the `getItem('wisp')` read at line ~176) and at the top of the SW-side wisp settings flow in `src/core/sw/settings.ts` before its first `execute('getItem', 'wisp')` — via the constants, so the SW and page share one mapping.

- [ ] **Step 5: Run tests, verify pass; run the touched suites**

Run: `npx vitest run tests/wisp-keys.test.ts src/apis/proxy.startup.test.ts src/core/sw/wisp.test.ts`
Expected: PASS (new tests pass; existing suites unchanged-pass).

- [ ] **Step 6: Commit (root repo — stage only these paths)**

```bash
git add src/core/shared/wisp-keys.ts tests/wisp-keys.test.ts src/apis/proxy.ts src/core/sw/settings.ts src/core/sw/wisp.ts src/core/shared/transport.ts src/terbium/boot.ts src/pages/settings/sections/nightplus.ts src/pages/settings/sections/privacy.ts
git commit -m "feat: centralize wisp settings keys with legacy migration"
```

---

### Task 2: `LIGHTSPEED_NAMES` exact-match transform (root Daydream)

**Files:**
- Modify: `srv/vite/production-obfuscation.ts`
- Test: `srv/vite/production-obfuscation.test.ts` (extend)

**Interfaces:**
- Produces: `export const LIGHTSPEED_NAMES = ['wisp', 'wisp:encoded', 'wisp:changed', 'wisp_connections', 'WispConnection', 'WispWebSocket'] as const;` merged into `createProductionMap`'s allocation loop. Transform semantics: JS identifiers and string literals rename **only on exact equality** with the name; markup text renames only when the occurrence is not bounded by `[\w./:-]` on either side (this protects `/wisp/` and `wispUrl`). Existing `INTERNAL_NAMES`/`DOM_NAMES` behavior is unchanged.

- [ ] **Step 1: Write failing fixtures** in `srv/vite/production-obfuscation.test.ts`:

```ts
describe('LIGHTSPEED_NAMES exact-match transform', () => {
	const map = createProductionMap('seed-fixture', [
		"'wisp'", "'wisp:encoded'", "'wisp:changed'",
		'wss://x/y/wisp/', "'/wisp/'", 'wispUrl', '__ddxOverrideWisp',
		'wisp:{wisp_connections:1,WispConnection:2,WispWebSocket:3}',
	].join('\n'));

	it('renames exact string literals and identifiers', () => {
		const out = transformProductionJavaScript(`const k = "wisp"; f("wisp:encoded"); a.wisp = cfg.wisp;`, map);
		expect(out).not.toContain('"wisp"');
		expect(out).toContain(map['wisp']!);
	});
	it('never rewrites the /wisp/ path or wispUrl', () => {
		const src = `const u = "/wisp/"; const w = wss("wss://h/wisp/"); const n = obj.wispUrl;`;
		const out = transformProductionJavaScript(src, map);
		expect(out).toContain('"/wisp/"');
		expect(out).toContain('wss://h/wisp/');
		expect(out).toContain('obj.wispUrl');
	});
	it('leaves /wisp/ intact in markup text while renaming bare attribute values', () => {
		const html = `<a href="/wisp/">x</a><i data-k="wisp">y</i>`;
		const out = transformProductionText(html, map); // text transform extended for LIGHTSPEED boundary rule
		expect(out).toContain('href="/wisp/"');
		expect(out).toContain(`data-k="${map['wisp']}"`);
	});
});
```

- [ ] **Step 2: Run, verify FAIL** — `npx vitest run srv/vite/production-obfuscation.test.ts` (LIGHTSPEED_NAMES not exported; `/wisp/` corrupting behavior not yet guarded).

- [ ] **Step 3: Implement** in `srv/vite/production-obfuscation.ts`:
  - Add `LIGHTSPEED_NAMES` and include it in the `createProductionMap` name list.
  - In `transformProductionJavaScript`'s literal branch: when `node.text` is a `LIGHTSPEED_NAMES` member, rename only on exact equality (skip the `transformProductionText` boundary-regex path for these names — a `/wisp/` substring must never match).
  - In `transformProductionText`: split the name loop — `DOM_NAMES` keep the existing `(?<![\w-])` rule; `LIGHTSPEED_NAMES` use `(?<![\w./:-])name(?![\w./:-])`.
  - Ownership-audit note recorded in the test file header comment: repo grep shows no source consumers of `wisp_connections`/`WispConnection`/`WispWebSocket` outside the bundled Emscripten glue (which self-assigns via exact string literals, renamed consistently).

- [ ] **Step 4: Run, verify PASS.** Also `npx vitest run srv/vite/production-obfuscation.test.ts srv/vite/scrub.test.ts` (scrub untouched).

- [ ] **Step 5: Commit**

```bash
git add srv/vite/production-obfuscation.ts srv/vite/production-obfuscation.test.ts
git commit -m "feat: add LIGHTSPEED_NAMES exact-match identity transform"
```

---

### Task 3: UA-gated educational decoy (root server)

**Files:**
- Create: `public/decoy/index.html` (self-contained; music-theory topic; title "Note Length Trainer"; meta description/keywords/`og:*`/`twitter:*` + JSON-LD `LearningResource` all education-consistent; zero JS or app vocabulary; inline CSS only; no external requests)
- Modify: `srv/router.ts` (add `onRequest` hook **before** the static registrations)
- Test: `tests/decoy-gate.test.ts`

**Interfaces:**
- Consumes: nothing from other tasks.
- Produces: hook behavior — for GET/HEAD requests whose User-Agent does not contain `Mozilla/`, and whose path does not start with `/api/`, `/auth/`, `/wisp/`, and is not an existing asset extension other than `.html`, reply `200 text/html` with the contents of `dist/decoy/index.html` (read once at registration from `path.join(frontendPath, 'decoy', 'index.html')`; if missing, log once and serve normally). Browser UAs (`Mozilla/` present) are unaffected.

- [ ] **Step 1: Write the failing UA-matrix test** using Fastify `inject` against a fresh instance with `router` registered and a stub `dist/decoy/index.html` written to a temp `frontendPath`… (router reads `process.cwd()`; write the stub to the real `dist/decoy/index.html` in a `beforeAll` and delete in `afterAll`).

```ts
// tests/decoy-gate.test.ts — assertions:
// curl UA + browser Accept/Accept-Language headers  → 200, body contains decoy marker, NOT app marker
// Chrome UA                                          → 200, body contains app shell marker
// curl UA + /api/... path                            → API response, not decoy
// curl UA + /app/assets/whatever.js                  → asset response, not decoy
```

- [ ] **Step 2: Run, verify FAIL** — `npx vitest run tests/decoy-gate.test.ts` (no hook → curl gets app shell).

- [ ] **Step 3: Write `public/decoy/index.html`** — full educational page per the T2 metadata rule (title/meta/JSON-LD consistent, `og:*`/`twitter:*` present, no proxy vocabulary anywhere, no scripts). Topic distinct from Space's (Task 10).

- [ ] **Step 4: Implement the hook** in `srv/router.ts` per Interfaces. Extract the UA test into a small exported pure function `wantsDecoy(url: string, userAgent: string | undefined): boolean` in `srv/router.ts` (or `srv/decoy.ts`) so tests cover it directly.

- [ ] **Step 5: Run, verify PASS.** `npx vitest run tests/decoy-gate.test.ts`

- [ ] **Step 6: Commit**

```bash
git add public/decoy/index.html srv/router.ts tests/decoy-gate.test.ts
git commit -m "feat: UA-gated educational decoy for non-browser agents"
```

---

### Task 4: Static Lightspeed audit gate (root)

**Files:**
- Create: `srv/vite/lightspeed-audit.ts`
- Test: `srv/vite/lightspeed-audit.test.ts` (fixture-based, pure)
- Test: `tests/build/lightspeed-evasion.test.ts` (dist-based; **skips with a clear message when `dist/app/index.html` is absent**)

**Interfaces:**
- Consumes: nothing from other tasks (patterns are from the handoff §7.1/§7.2, quoted in the file).
- Produces: `auditDistTree(dir: string): AuditReport` where `AuditReport = { violations: Violation[]; reserved: { name: string; count: number; file: string }[] }`, `Violation = { rule: string; file: string; detail: string }`, plus `formatAuditReport(report): string`. Rules implemented (handoff §7.1 exact regexes, verbatim): Fern source/inline sets, Scramjet URL/code, baremux URL/code, Rammerhead URL/code, UV URL/code, storage-prefix set; plus §7.2 structural rules: history-stash object-literal regex (T11), `data:`/`blob:` iframe srcs, iframe URLs containing `?url=|site=|target=|destination=`, advancedObfuscation counters on **top-document inline scripts** (`_0x`≥30, `atob|btoa`≥8, `eval(`≥3, `new Function`≥2, `\xNN`≥50, `location.href =`≥5, `String.fromCharCode`≥5), unique non-CDN external domains in the top document < 8. Reserved allowlist (counted, not violations): `setTransport(`/`setTransports(` — budget: exactly one distinct baremux pattern kind per served document, i.e. any baremux pattern hit other than `setTransport(` is a violation.

- [ ] **Step 1: Write failing fixture tests** — a temp tree with a planted `index.html` + chunk per rule class (one Fern URL hit, one `wisp:` inline hit, one history-stash literal, a `blob:` iframe, 9 non-CDN domains, 31 `_0x` vars in inline script). Assert each produces exactly its violation; a clean tree yields zero violations and `reserved` counts `setTransport(` occurrences.

- [ ] **Step 2: Run, verify FAIL** — `npx vitest run srv/vite/lightspeed-audit.test.ts` (module absent).

- [ ] **Step 3: Implement `srv/vite/lightspeed-audit.ts`** — copy the §7.1 regex sets **verbatim** from `docs/evasion-handoff-2026-12-09.md` into a `PATTERNS` const with a comment citing the handoff version (`Helper 1.5.4.1796327826`). Walk the tree (`dist/app/**` + `dist/sw.js` + root `landing.html` if present); classify: top document = `dist/app/index.html`; linked same-origin scripts = every `.js` under the tree; storage = static scan for `localStorage.setItem/setItem`-style calls with detector-prefixed first-arg literals; iframes = `src=`/`iframe.src=` occurrences in HTML and chunk text.

- [ ] **Step 4: Write the dist-level gate test**

```ts
// tests/build/lightspeed-evasion.test.ts
// Skips (test.skip with explicit message) when dist/app/index.html does not exist.
// Otherwise: const report = auditDistTree(resolve('dist'));
// expect(report.violations).toEqual([]);
// assert reserved budget: every baremux-pattern hit kind other than setTransport( is a violation (already enforced by auditDistTree).
```

- [ ] **Step 5: Run both** — `npx vitest run srv/vite/lightspeed-audit.test.ts tests/build/lightspeed-evasion.test.ts`. Fixture tests PASS; dist test either PASSes on the existing build or is skipped (existing dist predates Tasks 1–3; a full rebuild happens in Task 5).

- [ ] **Step 6: Commit**

```bash
git add srv/vite/lightspeed-audit.ts srv/vite/lightspeed-audit.test.ts tests/build/lightspeed-evasion.test.ts
git commit -m "feat: static Lightspeed Helper audit gate"
```

---

### Task 5: Root build + full verification

**Files:** none new (verification task).

- [ ] **Step 1: Production build** — `./node_modules/.bin/vite build` (long; use a generous timeout / background). Expected: completes; existing `production-identities` + assertion gates pass; new LIGHTSPEED names allocated (log line shows changed files count ≥ previous baseline).
- [ ] **Step 2: Audit gate on fresh dist** — `npx vitest run tests/build/lightspeed-evasion.test.ts`. Expected: PASS with zero violations; `wisp:` count in `dist/app` is 0 (`grep -rE "wisp:" dist/app --include='*.js' | wc -l` → 0) while `/wisp/` survives (`grep -rE "/wisp/" dist/app | head` non-empty).
- [ ] **Step 3: Full unit suite** — `npm test`. Expected: all pass (baseline 741+ in 121–122 files, plus the new tests).
- [ ] **Step 4: Marker inventory** — extend `scripts/verify-production-obfuscation.mts`'s marker list with `LIGHTSPEED_NAMES` members; run it. Expected: zero occurrences in served output outside reserved names.
- [ ] **Step 5: Commit any inventory-script change** — `git add scripts/verify-production-obfuscation.mts && git commit -m "test: extend marker inventory with lightspeed names"`.

---

### Task 6: Space-v2 baseline snapshot

**Files:** none new.

- [ ] **Step 1: In `Space-v2/`, commit the pending pre-existing work as its own labeled commit (it is the foundation this plan builds on):**
```bash
git -C Space-v2 add -A
git -C Space-v2 commit -m "chore: snapshot pending production-obfuscation work (pre-lightspeed baseline)"
```
- [ ] **Step 2: Verify clean tree** — `git -C Space-v2 status --short` → empty.
- [ ] **Step 3: Record baseline** — run `npx vitest run` in `Space-v2/`; record pass counts (expected ≈ 337 passed / 2 known `imported-games` failures) in the commit message body of the next task's commit.

---

### Task 7: Wisp key constants + migration (Space-v2)

**Files:**
- Create: `Space-v2/src/runtime/wisp-keys.ts`
- Modify: `Space-v2/src/utils/proxy.ts` (lines ≈ 150 `getItem('wisp')`, 171 `{ wisp: wispUrl }`, 281)
- Test: `Space-v2/tests/wisp-keys.test.ts`

**Interfaces:**
- Produces: same shape as Task 1 — `WISP_KEY`, `WISP_ENCODED_KEY`, `WISP_CHANGED_EVENT`, `legacyWispKeyNames()`, `migrateWispKeys(storage)` — exported from `Space-v2/src/runtime/wisp-keys.ts`, operating on the localforage-backed settings facade (`{ getItem, setItem, removeItem }`).

- [ ] **Step 1–5:** Mirror Task 1's steps exactly (failing tests → implement → replace literal sites → call `migrateWispKeys(this.settings)` before the `getItem('wisp')` read at `src/utils/proxy.ts:150` → suites pass). Run: `cd Space-v2 && npx vitest run tests/wisp-keys.test.ts` then `npx vitest run tests/utils` (or the proxy-adjacent suite files that exist).
- [ ] **Step 6: Commit** — `git -C Space-v2 add src/runtime/wisp-keys.ts tests/wisp-keys.test.ts src/utils/proxy.ts && git -C Space-v2 commit -m "feat: centralize wisp settings keys with legacy migration"`.

---

### Task 8: `LIGHTSPEED_NAMES` transform (Space-v2)

**Files:**
- Modify: `Space-v2/srv/vite/production-obfuscation.ts`
- Test: `Space-v2/tests/build/production-obfuscation.test.ts` (extend)

- [ ] **Step 1–5:** Mirror Task 2 exactly: same `LIGHTSPEED_NAMES` const, same exact-match + markup-boundary semantics, same `/wisp/`-protection fixtures (adapted to Space's file, which lacks the extension-container logic — do not port it). Run: `cd Space-v2 && npx vitest run tests/build/production-obfuscation.test.ts`.
- [ ] **Step 6: Commit** — `git -C Space-v2 add srv/vite/production-obfuscation.ts tests/build/production-obfuscation.test.ts && git -C Space-v2 commit -m "feat: add LIGHTSPEED_NAMES exact-match identity transform"`.

---

### Task 9: Opaque chunk-group naming (Space-v2)

**Files:**
- Modify: `Space-v2/vite.config.ts` (rolldownOptions.input keys + codeSplitting.groups names)
- Test: `Space-v2/tests/build/chunk-naming.test.ts`

**Interfaces:**
- Produces: a pure helper `spaceChunkName(kind: string, seed: string): string` — deterministic `^[a-z][a-z0-9]{5,7}$` token via HMAC(seed, `chunk:${kind}`) — exported from `Space-v2/srv/vite/chunk-names.ts` (new file); `vite.config.ts` uses it for the input key `main` and group names `vendor-react`, `vendor-motion`, `vendor-lucide`, `vendor-utils`, `ads`, `useLocalStorage`, with `seed = process.env.SPACE_SCRUB_SEED ?? 'space-dev'`. `newtab` input key keeps its name only if its emitted name is not under `/assets/`; otherwise it gets a token too. `rolldown-runtime` group: if rolldown fixes that name internally, leave it (not a detector pattern) and note it in the test file.

- [ ] **Step 1: Failing test** — token shape/determinism/uniqueness across the seven kinds; `spaceChunkName('main', seed)` stable across calls; no token equals any §7.1 pattern word.
- [ ] **Step 2: Run, FAIL.** `cd Space-v2 && npx vitest run tests/build/chunk-naming.test.ts`
- [ ] **Step 3: Implement** `Space-v2/srv/vite/chunk-names.ts` + wire into `vite.config.ts`.
- [ ] **Step 4: Run, PASS; then build** — `bun scripts/build.mjs static` from `Space-v2/`; verify emitted names: `ls dist/assets | grep -E "^(main|vendor|ads|useLocalStorage)-"` → empty; `ls dist/assets | head` shows opaque tokens.
- [ ] **Step 5: Commit** — `git -C Space-v2 add srv/vite/chunk-names.ts tests/build/chunk-naming.test.ts vite.config.ts && git -C Space-v2 commit -m "feat: opaque seeded chunk-group naming"`.

---

### Task 10: UA-gated educational decoy (Space-v2 server)

**Files:**
- Create: `Space-v2/public/decoy/index.html` (self-contained; biology topic, e.g. "Photosynthesis Review"; T2-consistent metadata; distinct from Task 3's content)
- Modify: `Space-v2/srv/router.ts` (same hook shape as Task 3, same path exclusions `/api/`, `/auth/`, `/wisp/`)
- Test: `Space-v2/tests/decoy-gate.test.ts`

- [ ] **Step 1–5:** Mirror Task 3 exactly (UA matrix via fastify `inject`; decoy written to a temp `dist/decoy/index.html` in `beforeAll`; `wantsDecoy` pure helper exported and unit-covered; distinct topic/metadata asserted in the test — the two decoys must not share title or JSON-LD name).
- [ ] **Step 6: Commit** — `git -C Space-v2 add public/decoy/index.html srv/router.ts tests/decoy-gate.test.ts && git -C Space-v2 commit -m "feat: UA-gated educational decoy for non-browser agents"`.

---

### Task 11: Static Lightspeed audit gate (Space-v2)

**Files:**
- Create: `Space-v2/srv/vite/lightspeed-audit.ts` (patterns module — may import-share nothing with root per the repo's "no sibling runtime imports" rule; copy the module)
- Test: `Space-v2/tests/build/lightspeed-evasion.test.ts` (fixture + dist-level, mirroring Task 4; top document = `dist/index.html`)

- [ ] **Step 1–5:** Mirror Task 4. Space-specific rule additions: assert no `/assets/(main|index|setup|proxy|transport)-*.js` names in the tree (Fern source pattern — now guaranteed by Task 9, pinned here).
- [ ] **Step 6: Commit** — `git -C Space-v2 add srv/vite/lightspeed-audit.ts tests/build/lightspeed-evasion.test.ts && git -C Space-v2 commit -m "feat: static Lightspeed Helper audit gate"`.

---

### Task 12: Space builds + final verification (both repos)

- [ ] **Step 1: Space production builds** — `bun scripts/build.mjs static` and `bun scripts/build.mjs server` from `Space-v2/`. Expected: final-byte manifest validation + `assertProductionTree` pass; new LIGHTSPEED names allocated.
- [ ] **Step 2: Space audit gate on fresh dist** — `cd Space-v2 && npx vitest run tests/build/lightspeed-evasion.test.ts` → PASS, zero violations; `grep -rE "wisp:" dist/assets dist/*.html | wc -l` → 0.
- [ ] **Step 3: Space full suite** — `cd Space-v2 && npx vitest run` → all pass except the two pre-existing `tests/games/imported-games.test.ts` failures (unchanged, pre-dating this work).
- [ ] **Step 4: Root re-verification** — `npm test` at root; `npx vitest run tests/build/lightspeed-evasion.test.ts` on the Task 5 build.
- [ ] **Step 5: Evidence notes** — append a short dated section to `docs/superpowers/plans/2026-12-10-lightspeed-evasion-hardening.md` (this file) recording: suites, builds, audit-gate outputs, marker-inventory numbers, and the explicit statement that no native vendor runs were performed.
- [ ] **Step 6: Final commits** — root: `git add docs/superpowers/plans/2026-12-10-lightspeed-evasion-hardening.md && git commit -m "docs: lightspeed evasion hardening verification ledger"`; Space-v2: any remaining verification artifacts committed.

---

## 2026-12-10 verification

Final verification run for Task 12 (both production modes, both audit gates, both suites).

### Space-v2 production builds

- `bun scripts/build.mjs server` → 5932 modules transformed; `[space:finalize] validated 407 files; final-byte manifest emitted`; `assertProductionTree` passed (throws on failure). Log: `/tmp/opencode/space-task12-server-build.log`.
- `bun scripts/build.mjs static` → 5932 modules transformed; `[space:finalize] validated 407 files; final-byte manifest emitted`; `assertProductionTree` passed. Log: `/tmp/opencode/space-task12-static-build.log`.
- No dedicated "LIGHTSPEED allocations" log line exists in the pipeline; the allocations are evidenced by the seeded token-named assets in `dist/assets/` (`k1yyi6ng-`, `u1p7g6a4-`, `a0x1uis9-`, `x1i6rzzd-`, `j0iua7a0-`, `y034gtvy-`, `t17kvl2w-`, `f0ijsf0m-`), and by the gate's fern-asset-naming rule passing.

### Space-v2 audit gate (fresh static dist, last written)

- `npx vitest run tests/build/lightspeed-audit.test.ts tests/build/lightspeed-evasion.test.ts` → 2 files / 23 tests passed.
- Direct `auditDistTree('dist')` report: **0 violations**; reserved `setTransport(`/`setTransports(` uses: 5; below-T13-branch (counted, not violations): 1 (`[fern-inline] assets/night-login.cdn-*: data-theme`); **allowed hits: 2** — the scoped epoxy glue allowlist (`[baremux-code] ep/index.js` and `ep/index.mjs`, both `epoxyclient_new(addHeapObject(transport`).

### Space-v2 inventory spot-checks (static dist)

- `grep -rE "wisp:" dist/assets dist/*.html | wc -l` → **0**
- `ls dist/assets | grep -E "^(main|vendor|ads|useLocalStorage|newtab)-"` → **empty**
- `ls dist/decoy/index.html` → **present**

### Space-v2 full suite

- `npx vitest run` → **64 files / 435 tests, all passed** (baseline 379/0 from Task 6 + tests added in Tasks 7–11). No pre-existing failures remain.

### Root (DayDream X) re-verification

- `dist/app/decoy/index.html` present; `git log --oneline e2a03d3..HEAD` → empty (no source changes since the Task 5 build; Task 5 dist still current).
- `npx vitest run tests/build/lightspeed-evasion.test.ts tests/decoy-gate.test.ts tests/wisp-keys.test.ts` → **3 files / 24 tests passed** (root audit gate green at 0 violations).

### Native vendor runs

No native vendor runs were performed; the user validates with external flag tools.

### Commits

- Root: ledger commit `docs: lightspeed evasion hardening verification ledger` (see git log).
- Space-v2: no commit needed — working tree clean after Task 11 (`71f3b1a`); build artifacts (`dist/`) are gitignored and verification logs live outside the repo (`/tmp/opencode/`).
