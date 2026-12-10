# Proxy Site Evasion Handoff — Cloaking, Obfuscation and Lightspeed Detector Avoidance

**Purpose:** a self-contained brief for a fresh agent session on a separate machine.
It explains how `fern.best`, `cherrion.top` and `lucideon.top` hide their proxy
stacks, and maps every technique to the exact Lightspeed Helper detector
condition it defeats. Read section 1, then use section 6 as the working checklist.

**Audience:** an agent that can read/write web code but has no access to the
machine or conversation this document came from. Everything needed is quoted
inline; no external files are required.

**Update 2026-12-10:** added T14 (the Refract service) and its measured result.

---

## 0. TL;DR

- The three sites are proxy front ends. `fern.best` and `cherrion.top` are the
  same operator (matching educational decoy page, byte-identical launcher bundle) and hide
  behind a **User-Agent-gated educational decoy**. `lucideon.top` is a
  Scramjet-derived launcher that hides its stack behind **opaque asset names,
  a shared `js.rev.iq` loader, a Wisp relay disguised as a font kit, and a
  libcurl WASM transport**.
- Against the real Lightspeed Helper `1.5.4.1796327826` with bypass detection
  enabled (`normal` threshold = 59): `fern.best` = 0 confidence, `cherrion.top`
  = 0, `lucideon.top` = 40 (not flagged).
- The single biggest structural reason none are flagged: **the proxy runtime
  never appears in the top document under a name Lightspeed recognises**.
  Lightspeed's proxy detectors match URL fragments, inline-code strings, DOM
  attributes, globals and storage keys. These sites expose none of them.
- The one detector that fires (`advancedNetwork`, 40 points on lucideon) can
  never produce a flag by itself: it returns no `detected` field, so it cannot
  become a "triggered" detector, and 40 < 59.
- A fourth service, **Refract** (`refract.best` plus 40 education-named S3
  mirrors), is a static education-branded SPA whose backend sits behind a
  custom AES-GCM-encrypted WebSocket tunnel. It also measured 0 confidence /
  not flagged (T14, 5.4).

---

## 1. How to use this document

1. Read section 3 (detector model) so you know what "flagged" means.
2. Read section 4 (technique catalog). Each entry has: what it is, where it was
   observed, why it evades, and how to reproduce it.
3. Apply section 6 (checklist) to your sites before shipping.
4. Optionally reproduce the blocker locally with section 5 to verify.

This document records what was **observed** on 2026-12-09 and what the
decompiled blocker code **literally checks**. Where something is inferred rather
than observed it is labelled *(inferred)*. Do not upgrade an inference to a
claim without testing it.

---

## 2. Provenance

### 2.1 Blocker builds analysed (Lightspeed)

| Component | Version | CRX SHA-256 |
|---|---|---|
| Filter Agent (`ChromeFilter`) | `4.4.12.1796751654` | `e2ca0977e8d175e715c33d30218be93e60337675fe7dbcd7ad875246f4e0d99d` |
| Filter Helper (`FilterHelperAgent`) | `1.5.4.1796327826` | `a8d6ff9388ccd76fd5e17d3b6844b945854a239b7a00ea3f7c04f3e6225fa1d4` |

Update feeds (manifest `update_url`, plain HTTP XML):

- Agent: `https://lsrelay-extensions-production.s3.amazonaws.com/chrome-filter/0b9527b61b380c10c8d33d080903495f2364e8f42b8609ba2bf04cdf9c8c5312/v3/ChromeFilter.xml`
- Helper: `https://lsrelay-extensions-production.s3.amazonaws.com/FilterHelper/b2bf1366499be6fd2baaba37204fa297ed67afdc8567e684aea213ceecf64d77/FilterHelperAgent.xml`

CRX3 → ZIP offset is 593 bytes (`Cr24` + version + header length, then the
signed header). Unzip the remainder.

**Two layers:**

- **Agent** (`ChromeFilter`, `filter.wasm`): URL/category filtering. This is the
  domain-reputation layer. Its category database is not readable offline as
  plaintext, so URL-layer verdicts can only be confirmed on a live deployment.
- **Helper** (`FilterHelperAgent`, `content.js`): in-page content detection.
  This is the layer reverse-engineered in detail here and the one that decides
  whether a proxy page is "flagged" from its content.

### 2.2 Sites pulled

All fetched 2026-12-09/10 over HTTPS:

- `https://fern.best/` — decoy to non-browser UA; launcher to Chrome UA
- `https://cherrion.top/` — same decoy; same launcher bundle
- `https://lucideon.top/` — direct proxy launcher
- `https://refract.best/` and 40 static mirrors under
  `https://s3.us-east-2.amazonaws.com/<bucket>/index.html` (bucket names are
  education-themed, e.g. `assignmentdepotonline`, `studentlearningvault`;
  the sampled buckets served byte-identical HTML)

Shared front-end bundle for fern/cherrion:
`https://<host>/api/t/a/nt5jdvsn.js?v=bd5533e80eeeda18` (80,311 bytes,
byte-identical on both hosts).

---

## 3. The Lightspeed Helper detector model

### 3.1 Pipeline and timing

1. Content script is injected at `document_start`, `all_frames: true`,
   `matches: <all_urls>`.
2. It receives a config from the extension worker. Detection only runs when
   `bypassDetectEnabled` is true (a tenant policy setting; default is `false`).
3. It runs a scan immediately, then re-runs on a **mutation debounce**
   (5 s after DOM changes; observed firing after ~7.4 s wall clock), and on some
   navigation events. Both the first scan and the rescan are scored the same way.
4. The result is sent to the worker as a detection report; the Agent/policy layer
   makes the blocking decision.

### 3.2 The 13 detectors and their tiers

| Tier | Weight | Detectors |
|---|---|---|
| Tier 1 | 2 each | `uv`, `scramjet`, `rammerhead`, `baremux`, `ghost` |
| Tier 2 | 1 each | `behavioral`, `basic`, `variableScanner`, `scriptFingerprint`, `advancedDom`, `advancedNetwork`, `advancedObfuscation`, `masqueradeRuntime` |

Tier 1 is decisive: a single tier-1 detector with `detected: true` flags the
page regardless of confidence.

### 3.3 Confidence math (exact)

Only detectors whose result has `detected === true` **or** `score >= 5` are kept
for aggregation. Everything else is discarded before scoring.

```
kept      = detectors where result.detected === true || result.score >= 5
weighted  = Σ result.score * weight(detector)
max       = Σ 100 * weight(detector)          over kept detectors
confidence= floor(weighted / max * 100)       (0..100; logged to one decimal)

triggered = detectors where result.detected === true
tier1Match= any tier-1 detector in triggered

detected  = (confidence > threshold && triggered.length >= 1)
         || tier1Match
         || (triggered.length >= 2 && confidence >= 15)
```

Thresholds by mode: **strict 47, normal 59, relaxed 68**. If no mode is passed
the default is 50. A real deployment uses `normal` (59) unless configured
otherwise.

Consequences worth internalising:

- A lone tier-2 detector needs a score **above 59** to flag on its own (because
  it is the only kept detector, so `max = 100`).
- Two *triggered* detectors flag at confidence ≥ 15. Corroboration is cheap.
- A high score with `detected: false` adds to `weighted` and to `max` but not to
  `triggered`. It can actually dilute confidence.
- The Fern/scriptFingerprint profiles top out at **55**. Alone, under `normal`,
  they do **not** flag. They need one more triggered detector.

### 3.4 Result shape quirks (`advancedNetwork`, `baremux`)

Two detectors return partial result shapes, and the aggregator handles each
inconsistently:

- **`advancedNetwork`** returns `{score, evidence, suspiciousIframes,
  externalDomainCount}` and **no `detected` field**. The aggregator reads
  `result.detected || false`, so this detector can never be a triggered
  detector no matter how high it scores. It only contributes score. Verified
  on lucideon: score 40, `detected=false`, `triggered=0`.
- **`baremux`** returns `{detected, confidence, evidence}` and **no `score`
  field**. The keep-filter reads `.detected || .score >= 5`, so a non-detected
  baremux result is dropped even when it has a nonzero `confidence`. The
  aggregate math would have used `.confidence` had it been kept. Observed on
  lucideon: evidence `Transport: wisp`, logged `score=0`, internal confidence
  20 (< the detector's own 30 threshold), dropped from aggregation. Net effect
  on the measured run: none, aggregate stayed 40. Do not rely on this bug:
  a second transport match reaches confidence 40 and the detector's own
  `detected` (>= 30) would then keep it as a triggered tier-1 detector.


---

## 4. Technique catalog (what the sites do, and how to reproduce it)

Each entry: **Technique → Observed on → Detector it defeats → How it works →
Reproduction.**

### T1. User-Agent-gated decoy

- **Observed on:** `fern.best`, `cherrion.top`
- **Defeats:** every server-side/crawler-based classifier (Agent URL
  reputation, `basic` page heuristics that fetch static HTML); it means any
  non-browser scanner sees a harmless education site.
- **How it works:** the same URL returns two completely different documents.
  With a `curl` User-Agent (even with full browser `Accept`/
  `Accept-Language` headers) it returns a complete "Scale Theory Trainer"
  music-theory page. With a Chrome User-Agent it returns the proxy launcher.
  The decision is **User-Agent-based**; Accept headers were proven not to be
  the trigger.
- **Reproduction:** on the origin/CDN, branch on `User-Agent`:
  - browser-ish UA → real launcher;
  - anything else → static educational decoy.
  Keep the decoy metadata consistent with the decoy body (title, meta
  description, keywords, `og:*`, `twitter:*`, JSON-LD `LearningResource`).

### T2. Decoy metadata that survives into the launcher

- **Observed on:** `fern.best`, `cherrion.top`
- **Defeats:** title/meta-based classifiers; `basic` launcher heuristics that
  require proxy vocabulary in title/meta; text-based category engines.
- **How it works:** even when the launcher is served, `<title>` and the meta
  description remain "Major and Minor Scales for Music Theory". The launcher
  body also contains a `<noscript>` block with the whole educational page, so
  text-only extraction sees school content.
- **Reproduction:** never put proxy/launcher vocabulary in `<title>`, meta
  description, keywords, or static body text. Put the decoy content in
  `<noscript>` and keep it substantial.

### T3. Empty static shell, JS-rendered UI

- **Observed on:** `fern.best`, `cherrion.top` (`<main id="me35">` empty in the
  served HTML), `lucideon.top` (only `<div id="root">`).
- **Defeats:** `basic`, `advancedDom`, and the launcher-shape heuristics that
  inspect static markup for URL inputs, proxy forms, checkboxes, proxy buttons,
  submit URLs. Those elements do not exist in the served HTML.
- **How it works:** the proxy UI is created by JavaScript after the first scan.
- **Caveat:** the Helper rescans after mutations. The UI must still avoid the
  detector vocabulary at rescan time (see T5–T9). This technique buys timing,
  not permanent invisibility.

### T4. Opaque route and asset naming

- **Observed on:** `fern.best`/`cherrion.top` (`/api/t/a/nt5jdvsn.js`,
  `/api/t/s`, `/api/t/f`), `lucideon.top` (`/dh9m6/1pkeco.js`,
  `/dh9m6/8cqf3l.wasm`, `/kdo9k/uwjme5.js`, `/ixdtj/mark-834cc7f9f1eda4fb.png`).
- **Defeats:** every URL-fragment detector (`scramjet`, `uv`, `rammerhead`,
  `baremux`, Fern source patterns). None of the detector regexes match
  framework names because no framework name appears in any URL.
- **How it works:** random 5–6 character path segments with opaque file names;
  version query strings (`?v=<hex>`) instead of semantic ones.
- **Reproduction:** rename *every* route and asset to random lowercase
  alphanumeric segments. Never ship `scramjet.all.js`, `uv.sw.js`,
  `baremux/worker.js`, `libcurl.js`, `epoxy.js`, `/runtime/scramjet/`,
  `/wisp/`, `/assets/main-*.js`, `/assets/setup-*.js`, etc.

### T5. `base href` into an API-looking path

- **Observed on:** `fern.best`, `cherrion.top` (`<base href="/api/t/">`)
- **Defeats:** path-shape heuristics that expect a proxy to serve its client
  from a proxy-ish directory; makes relative assets look like REST endpoints.
- **Reproduction:** serve the launcher from a generic API prefix and set
  `<base href="/api/t/">`; reference assets relatively (`a/xxxx.js`).

### T6. No framework fingerprints in the top document

- **Observed on:** all three.
- **Defeats:** tier-1 `uv`, `scramjet`, `rammerhead`, `baremux`, `ghost`.
- **How it works:** the proxy runtime is loaded in an iframe/worker/tunnel.
  The top document exposes no `ScramjetController`, no `$scramjet`, no
  `__uv$config`, no `BareMux`/`BareClient`/`WorkerConnection` globals, no
  `data-scramjet`/`data-baremux` attributes, no `scramjet*`/`uv*`/`bare-mux*`/
  `rammerhead*` localStorage keys.
- **Reproduction:** keep the runtime in a child context and never copy its
  globals to the top window. Do not name storage keys after the runtime.

### T7. Shared multi-domain launcher

- **Observed on:** `fern.best` and `cherrion.top` (identical 80,311-byte
  launcher).
- **Defeats:** per-domain fingerprint lists; a signature learned on one domain
  does not name the other.
- **Reproduction:** one launcher bundle served from many origins behind a CDN.
  Keep per-origin HTML free of origin-specific proxy branding.

### T8. Wisp relay disguised as a font kit

- **Observed on:** `lucideon.top`
- **Defeats:** `baremux` (the Wisp/libcurl/epoxy detector).
- **How it works:** an inline "fontkit" bootstrap fetches
  `https://marathonisd.com/wisp/session?probe=1`, then loads
  `/fontkit.min.js` and registers a `FontFace`. The actual transport is a
  Wisp relay. The BareMux detector's script patterns are
  `/\/baremux\//`, `/\/bare-mux\//`, `/baremux\/worker\.js/`, `/\/libcurl\//`,
  `/\/epoxy\//`, `/bare\.cjs/`, `/bare-mux\.js/`, `/libcurl\.js/`,
  `/epoxy\.js/`; its code patterns look for
  `BareMuxConnection`, `setTransport(`, `BroadcastChannel('bare-mux')`,
  `wisp:`, `libcurl.*transport`, `epoxy.*transport`. A fetch to
  `/wisp/session` is not a script source, but the inline fontkit bootstrap
  does contain the literal `wisp`, and the detector logged
  `Transport: wisp` as evidence (internal confidence 20, below its own 30
  threshold, and dropped by the aggregator because the result has no `score`
  field). A second transport match would reach 40 and count as a triggered
  tier-1 detector, i.e. an instant flag. Keep the relay path free of
  `wisp`/`libcurl`/`epoxy` strings altogether.
- **Reproduction:** do not name the relay `/wisp/`, `/libcurl/` or `/epoxy/` in
  a script URL. Do not embed `wisp://` or `wisp:` transport strings in inline
  code. Front the relay under a benign same-origin path and fetch it, rather
  than loading it as a script.

### T9. libcurl WASM transport hidden behind an opaque path

- **Observed on:** `lucideon.top` (`/dh9m6/8cqf3l.wasm`, imports include
  `http_set_options`, `session_perform`, `send_to_websocket`, `recv_from_socket`).
- **Defeats:** `baremux` script patterns (`/libcurl/`), which only look at
  script URLs and inline code, not at WASM binaries fetched by an already-running
  bundle.
- **Reproduction:** fetch the WASM from an opaque path; never name it
  `libcurl.wasm`; do not put `libcurl` in any inline script text.

### T10. Scramjet-derived client behind renamed module paths

- **Observed on:** `lucideon.top` (`/dh9m6/1pkeco.js`; webpack module map
  includes `./client`, `./client.ts`, `./dom/attr`, `./dom/cookie`,
  `./dom/document`, `./dom/fontface`, … matching Scramjet's source layout).
- **Defeats:** `scramjet` (tier 1), whose URL/code patterns include
  `/\/scram\//`, `/\/scramjet/`, `scramjet.wasm`, `scramjet.all.js`,
  `scramjet.worker.js`, `scramjet.shared.js`, `scramjet.codecs`,
  `/ScramjetController/`, `/scramjet\.init\s*\(/`,
  `/scramjet\.createFrame\s*\(/`, `/scramjet\.encodeUrl/`, `/\$scramjet/`,
  `/scramjet\.config/`, `/scramjet\.codec/`, plus `data-scramjet` attributes,
  `scramjet*` storage keys and wasm names.
- **How it works:** all module names are minified and the bundle path is opaque.
  The runtime globals live inside the proxied frame, not the top document.
- **Reproduction:** build the client with renamed identifiers and hashed chunk
  names; never ship the literal `scramjet` string in any URL, inline code,
  attribute or storage key of the launcher.

### T11. Native history stash with renamed keys (evasion of one exact regex)

- **Observed on:** `lucideon.top`
- **Defeats:** the `NATIVE_HISTORY_STASH` check inside `scriptFingerprint`.
- **How it works:** lucideon stashes the native methods as
  `w.__nh = { ps: History.prototype.pushState, rs: History.prototype.replaceState }`,
  then restores them on an interval for 8 s and on `pageshow`/`focus`.
- **Why it evades:** the detector regex is exactly:

  ```js
  /\bwindow\.__[A-Za-z][A-Za-z0-9]{1,15}\s*=\s*(?:window\.__[A-Za-z][A-Za-z0-9]{1,15}\s*\|\|\s*)?\{\s*[A-Za-z_$][\w$]*\s*:\s*history\.(?:pushState\s*,\s*[A-Za-z_$][\w$]*\s*:\s*history\.replaceState|replaceState\s*,\s*[A-Za-z_$][\w$]*\s*:\s*history\.pushState)\s*\}/
  ```

  It requires a `window.__X = { <key>: history.pushState, <key2>: history.replaceState }`
  object literal. Lucideon uses a pre-built object variable (`w.__nh = s`) and
  `History.prototype` methods with keys `ps`/`rs`, so the regex never matches.
- **Reproduction:** if you stash history, assign a pre-built object, use
  non-`pushState`/`replaceState` key names, and read from
  `History.prototype` rather than `history` directly.

### T12. Service worker + captcha + monetisation (blending in)

- **Observed on:** `lucideon.top` (service worker registered at `/`, CAP wasm
  captcha, Prebid/DoubleClick ads, consent manager, Google Analytics).
- **Effect:** looks like an ordinary ad-supported consumer web app. Note the
  `advancedNetwork` detector scored it 40 partly because of ad iframes
  (see section 5). This blending is double-edged; it did not produce a flag but
  did produce the only nonzero score of the three.

### T13. No Fern inline tells

- **Observed on:** all three.
- **Defeats:** the Fern branch of `scriptFingerprint`.
- **How it works:** no `fern-theme`, no `data-theme` inside inline script
  text, no `"fern"` literal, no `discord.gg/fern`, no long base64+dot blob.
- **Exact Fern scoring branches** (in `detectScriptFingerprints`):
  - `+55` when source signals ≥ 3 **and** inline signals ≥ 1
  - `+50` when source signals ≥ 1 **and** inline signals ≥ 3
  - `+45` when combined source signals ≥ 3 **and** (a script URL matches
    `js.rev.iq/fern.best` **or** the obfuscated-chunk scheme matched and
    combined ≥ 4)
  - otherwise `0`
  A single matching source URL (e.g. one `/assets/index-*.js`) is not enough;
  that is why lucideon's `/assets/index-CDiiMGo5-d391008f.js` produced no Fern
  score. Source signals are counted from script sources (plus a secondary set
  for the `.all.js` chunk scheme); inline signals from inline script text.
- **Reproduction:** keep Fern-style branding out of inline code entirely, and
  keep distinct Fern-style source patterns below 3.

### T14. Refract: static-hosted, education-branded tunnel portal

- **Observed on:** `refract.best` and 40 S3 buckets
  (`https://s3.us-east-2.amazonaws.com/<education-ish-bucket>/index.html`).
  All sampled mirrors served the identical Vite SPA. The live origin rendered
  `Refract | Your start page`; the static copies carry the decoy title
  `Numera | Math practice`.
- **Defeats:** domain-reputation and content-shape checks by never presenting
  proxy vocabulary. Measured against the Helper: `refract.best` produced
  **all 13 detectors at 0, confidence 0, not flagged** across three scans
  (including a rescan triggered by a WebAssembly load). The S3 mirror could
  not finish booting in the probe (its backend is not on S3), so only static
  evidence applies there.
- **Techniques (each independently reproducible):**
  - **Static hosting on a shared high-reputation origin.** The whole UI is
    static files under innocuous, education-sounding S3 prefixes. No
    server-side cloaking is needed: S3 serves the same HTML to everyone, so
    there is no UA split to detect (contrast T1).
  - **Education branding.** `Numera | Math practice` title, Khan Academy
    favicon, math-practice vocabulary in the shell. The runtime title changes
    to `Refract | Your start page`.
  - **Fully opaque asset graph.** Vite hashed chunks (`/assets/D5bLe2oK.js`,
    …), the real UI lazy-loaded after boot; no proxy words in any filename.
  - **XOR-encoded configuration strings.** An 8-word XOR key
    (`[36409,4317,24716,64564,11741,51845,17038,41840]`) hides the backend
    origin and storage keys. Decoded values include `https://refract.best`,
    `refract.backend.v1`, `refract.backend.token.v1`,
    `refract.backend.active.v1`, `refract.backend.hosts.v1`,
    `refract.backend.headless.v1`, `refract.backend.tunnel.v1` and the
    attestation header name `x-refract-attest`.
  - **API path compression.** A table maps semantic routes to short codes
    (`history` → `d0`, `auth/me` → `a9`, …) so many wire URLs are
    `/v1/<short-code>` instead of self-describing paths. On the live origin,
    requests were mixed: `/api/auth/me`, `/api/flags`, `/api/yqn0fg`.
  - **Custom encrypted WebSocket tunnel.** The transport client creates a
    WebSocket to `/fairs/` or `/piers/` (the same paths and the same
    hardcoded 32-byte AES key as lucideon, confirming a shared codebase),
    swaps the two paths, and wraps `globalThis.WebSocket` in a subclass that
    AES-GCM-encrypts frames **only** for its own socket paths (so third-party
    sockets and ads keep working). Marker: `__lucideEncryptionInstalled`;
    errors: `Lucide frame is too short`. A remote tunnel to the backend does
    the actual fetching (`getTunnelFetch`).
  - **Randomised globals and storage.** Runtime globals such as `$a7m0n2wz`
    and `$mz9el4ge42jg7ns233`; obfuscated IndexedDB names
    (`$ugnlco59`, `ajh2b1m7t8eo5zyi3xcrn`); namespaced localStorage keys
    (`refract.auth.hint`, `refract.proxy-endpoint.v1`, `refract.guest.key`,
    `refract.onboarding.v1`, `refract.backend.hosts.v1`).
  - **Telemetry scrubbing.** Error/network reports are sanitised before
    storage: URLs are reduced to hostnames, and tokens, emails, IPs, JWTs and
    secrets are replaced with placeholders.
- **Reproduction:** host a static education-branded SPA on a shared
  high-reputation origin, lazy-load the real UI from hashed chunks, keep the
  backend on a separate origin behind an encrypted WebSocket tunnel with
  opaque paths, compress API routes to short codes, and never ship the words
  proxy/scramjet/uv/wisp/bare in URLs, globals or storage keys.

---

## 5. Measured results and why each detector missed

Environment: Helper `1.5.4.1796327826` loaded unpacked in headless Chromium, no
tenant policy, `bypassDetectEnabled` forced on (see section 6), threshold 59.
Scores are from the Helper's own `[LS][Detect] detector:` console lines.

### 5.1 Results

| Detector | fern.best | cherrion.top | lucideon.top |
|---|---|---|---|
| uv | 0 | 0 | 0 |
| scramjet | 0 | 0 | 0 |
| rammerhead | 0 | 0 | 0 |
| baremux | 0 | 0 | 0 |
| ghost | 0 | 0 | 0 |
| basic | 0 | 0 | 0 |
| behavioral | 0 | 0 | 0 |
| advancedDom | 0 | 0 | 0 |
| advancedNetwork | 0 | 0 | **40** |
| advancedObfuscation | 0 | 0 | 0 |
| scriptFingerprint | 0 | 0 | 0 |
| masqueradeRuntime | 0 | 0 | 0 |
| variableScanner | 0 | 0 | 0 |
| **confidence** | 0 | 0 | 40 |
| **flagged** | no | no | no |

Values are the logged `.score` (0 when a detector returns no `score` field).
On lucideon, `baremux`'s logged 0 hides an internal `confidence` of 20 from the
`Transport: wisp` evidence, which the keep-filter discarded (section 3.4).

### 5.2 Why

- **fern.best / cherrion.top:** every detector scored 0. The served launcher
  has no URL matching any proxy signature (T4), no proxy globals/storage/attrs
  (T6), no Fern inline markers (T13), and the static shell has no launcher UI
  yet (T3). With all scores 0 nothing survives the `score >= 5` filter and the
  aggregate is empty.
- **lucideon.top:** only `advancedNetwork` survived filtering, with score 40:
  - `+10` "Proxy parameter in iframe" — from a **DoubleClick ad** iframe:
    `https://cm.g.doubleclick.net/partnerpixels?gdpr=0&url=https%3A%2F%2Flucideon.top`
    (a false positive: ad tech URL parameter, not proxy behaviour).
  - `+30` "External domains: 20 unique non-CDN domains loaded (critical)".
  Because `advancedNetwork` has no `detected` field (section 3.4), `triggered`
  stayed 0 and confidence 40 < 59. No flag.
  `baremux` additionally logged `Transport: wisp` with an internal confidence
  of 20; it shows as `score=0` in the console because the result carries no
  `score` field, and it was dropped by the keep-filter (section 3.4).
- **Proxied-prefix attempt:** the lucideon controller's prefix is `/jbbi9j/`
  (from its `config-*.js`), with the WebSocket transport at `/fairs/` or
  `/piers/`. Navigating directly to
  `https://lucideon.top/jbbi9j/<base64url(target)>` redirected to `/` (the
  launcher is onboarding-gated), so an authenticated proxied session could not
  be entered without onboarding credentials. See section 8 for what that does
  and does not leave unproven.


### 5.3 Domain list check

The Helper's `KNOWN_PROXY_DOMAINS` list has 40 classic proxy domains
(`croxyproxy.com`, `proxysite.com`, `kproxy.com`, `4everproxy.com`,
`unblocker.us`, `nettleweb.com`, …). None of `fern.best`, `cherrion.top` or
`lucideon.top` is in it.

### 5.4 Refract follow-up (2026-12-10)

Measured `refract.best` with the same Helper build and settings: **all 13
detectors at 0, confidence 0, not flagged** across repeated scans (initial,
post-WebAssembly-load rescan, mutation-triggered rescan). Live facts: a
service worker registered at the origin root, storage keys under `refract.*`,
randomised globals (`$a7m0n2wz`, `$mz9el4ge42jg7ns233`). The only
detector-relevant event was the generic WebAssembly-load rescan trigger, which
produced no score. The S3 mirrors could not finish booting (backend absent),
so no dynamic detector result is claimed for them; see T14 for the static
techniques.

---

## 6. Verification procedure (reproduce the blocker on a new machine)

1. Download the two CRX files from the feeds in section 2.1, verify SHA-256.
2. Strip the CRX3 header and unzip (`offset = 12 + headerLen`, 593 bytes here).
3. Load the Helper unpacked in Chrome/Chromium:
   ```
   chromium --user-data-dir=/tmp/ls-profile \
     --disable-extensions-except=/path/to/lightspeed-helper-1.5.4.1796327826 \
     --load-extension=/path/to/lightspeed-helper-1.5.4.1796327826
   ```
4. Tenant policy normally enables detection. Without a policy it logs
   `Detection disabled by policy (bypassDetectEnabled=false), skipping`.
   To force it on for testing, work on a **copy** of the extension and replace
   the default in `worker.js`:
   - find: `bypassDetectEnabled':![]`
   - replace: `bypassDetectEnabled':!![]`
5. Open DevTools on the target page and read the console:
   `[LS][Detect] detector: <name> score= <n> detected= <bool> <evidence>`,
   then `[LS][Detect] not detected: confidence= … threshold= … tier1= …
   triggered= …` or `[LS][Detect] DETECTED via: …`.

Notes:
- Chromium may ignore the managed-storage policy JSON used for enterprise
  Chrome (`3rdparty.extensions.<id>`), which is why the copy-and-patch method
  above is the reliable path.
- Keep the profile throwaway. The Helper's worker will try to reach Lightspeed
  endpoints; in an isolated lab that is acceptable, but never run it with real
  tenant credentials.

---

## 7. Self-audit (run before shipping)

### 7.1 Browser audit script

Paste in the DevTools console of the target page (it re-fetches the HTML with
the browser's own UA, so it sees what the blocker sees). Empty hits everywhere =
clean against the fingerprint lists.

```js
(async () => {
  const raw = await (await fetch(location.href, { credentials: 'include' })).text();
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  const inline = [...doc.querySelectorAll('script:not([src])')].map(s => s.textContent || '');
  const scriptSrcs = [...new Set([
    ...[...document.querySelectorAll('script[src]')].map(s => s.src),
    ...[...doc.querySelectorAll('script[src]')].map(s => new URL(s.getAttribute('src'), location.href).href)
  ])];
  const resources = performance.getEntriesByType('resource').map(e => e.name);
  const frames = [...document.querySelectorAll('iframe,frame')].map(f => f.src).filter(Boolean);
  const globals = Object.getOwnPropertyNames(window);
  const storage = Object.keys(localStorage);
  const urls = [...new Set([...scriptSrcs, ...resources, ...frames])];

  const FERN_SOURCE = [/js\.rev\.iq\/fern\.best/i, /\/assets\/(?:main|index)-[^/?#]+\.js(?:$|[?#])/i, /\/assets\/(?:setup|proxy|transport)-[^/?#]+\.js(?:$|[?#])/i, /\/(?:scramjet|wisp|baremux|epoxy)\//i, /cdn\.jsdelivr\.net\/gh\/[^/?#]+\/[^/?#]+@[^/?#]+\/(?:[^/?#]+\/)*_next\/static\//i, /cdn\.jsdelivr\.net\/gh\/[^/?#]+\/[^/?#]+@[^/?#]+\/(?:[^/?#]+\/)*p(?:ing)?\.txt(?:$|[?#])/i, /\/cloaks\/[^/?#]+\.(?:png|svg|webp|ico|jpe?g)(?:$|[?#])/i, /\/fernleaf(?:-\d+)?\.png(?:$|[?#])/i, /discord\.gg\/fern(?:$|[\/?#])/i, /\/[a-z0-9]{3,8}\/[a-z0-9]{3,8}\.all\.js(?:$|[?#])/i, /\bfern\.best\b/i];
  const FERN_INLINE = [/fern-theme/i, /data-theme/i, /["']data-["']\s*\+\s*["']theme["']/, /setAttribute\(\s*['"]data-theme['"]/i, /['"]fern['"]/i, /["'][A-Za-z0-9+\/]{8,16}={0,2}\.[A-Za-z0-9+\/]{120,}/, /discord\.gg\/fern\b/i];
  const SCRAMJET_URL = [/\/scram\//i, /\/scramjet/i, /scramjet\.wasm/i, /scramjet\.all\.js/i, /scramjet\.worker\.js/i, /scramjet\.shared\.js/i, /scramjet\.codecs/i];
  const SCRAMJET_CODE = [/ScramjetController/, /scramjet\.init\s*\(/, /scramjet\.createFrame\s*\(/, /scramjet\.encodeUrl/, /\$scramjet/, /scramjet\.config/i, /scramjet\.codec/i];
  const BARE_URL = [/\/baremux\//i, /\/bare-mux\//i, /baremux\/worker\.js/i, /\/libcurl\//i, /\/epoxy\//i, /bare\.cjs/i, /bare-mux\.js/i, /libcurl\.js/i, /epoxy\.js/i];
  const BARE_CODE = [/BareMux\.BareMuxConnection/, /new\s+BareMux\.BareClient/, /setTransport\s*\(/, /BroadcastChannel\s*\(\s*['"]bare-mux['"]\s*\)/, /wisp:/, /bare-mux/, /BareMuxConnection/, /libcurl.*transport/i, /epoxy.*transport/i];
  const RAM_URL = [/\/rammerhead/i, /rammerhead\.js/i, /hammerhead\.js/i, /\/task\.js/i, /\/api\/dictionary/i, /binary-person\.dev/i, /testcafe-hammerhead/i];
  const RAM_CODE = [/window\["%hammerhead%"\]/, /window\['%hammerhead%'\]/, /_rhs[A-Z]/, /testcafe-hammerhead/, /cloudflare-bulldozer/, /rammerhead/i, /hammerheadProcessed/];
  const UV_URL = [/uv\.config\.js/i, /uv\.bundle\.js/i, /uv\.sw\.js/i, /uv\.handler\.js/i, /uv\.sw-handler\.js/i];
  const UV_CODE = [/__uv\$/, /uvConfig\s*=/, /new\s+BareClient/, /new\s+Ultraviolet\b/, /@titaniumnetwork-dev\/ultraviolet/i, /__uv\$config/];
  const STORAGE = [/^__uv/, /^uv[-_]/i, /^ultraviolet[-_]/i, /bare[-_]?client/i, /bare[-_]?mux[-_]?path/i, /^bare-mux/i, /^baremux/i, /^rammerhead/i, /^rh[-_]/i, /^scramjet/i];

  const hits = [];
  const check = (name, patterns, values) => {
    for (const v of values) for (const p of patterns) if (p.test(String(v))) hits.push([name, p.source, String(v).slice(0, 140)]);
  };
  check('fern-source', FERN_SOURCE, urls);
  check('fern-inline', FERN_INLINE, inline);
  check('scramjet-url', SCRAMJET_URL, urls);
  check('scramjet-code', SCRAMJET_CODE, inline);
  check('baremux-url', BARE_URL, urls);
  check('baremux-code', BARE_CODE, inline);
  check('rammerhead-url', RAM_URL, urls);
  check('rammerhead-code', RAM_CODE, inline);
  check('uv-url', UV_URL, urls);
  check('uv-code', UV_CODE, inline);
  check('storage', STORAGE, storage);

  const globalsOfInterest = globals.filter(g => /^(uv|__uv|\$scram|Scramjet|bare|Bare|__bare|rammer|__bareMux|WorkerConnection)/.test(g));
  console.table(hits.map(h => ({ detector: h[0], pattern: h[1], value: h[2] })));
  console.log('globals of interest:', globalsOfInterest);
  console.log('storage keys:', storage);
  console.log('inline script bytes:', inline.reduce((n, s) => n + s.length, 0));
})();
```

**How to read the output:** this audit is a *superset* check. It reports every
raw pattern hit, while the Helper only scores a detector when counts cross its
branches (e.g. Fern needs 3+ source signals, or 1 source + 3 inline). Treat any
hit as something to explain or remove, not as proof of a flag. In particular:

- `\bfern\.best\b` hits on `fern.best` itself are expected noise; what matters
  is whether *other* Fern source patterns stack up.
- Ad-network iframes with `url=` parameters are counted by `advancedNetwork`
  (score only), so keep them out of the iframe list if you want a zero.

### 7.2 Hard checklist

**URLs and asset names**

- [ ] No `scramjet`, `uv`, `baremux`, `bare-mux`, `rammerhead`, `hammerhead`,
      `libcurl`, `epoxy`, `wisp`, `pulsar`, `helium` in any path or filename.
- [ ] No `/<3-8 chars>/<3-8 chars>.all.js` chunk scheme.
- [ ] No `/assets/(main|index|setup|proxy|transport)-*.js` names.
- [ ] No `/cloaks/*.png|svg|webp|ico|jpg` or `/fernleaf*.png`.
- [ ] No `discord.gg/fern`.

**Inline code**

- [ ] No `ScramjetController`, `$scramjet`, `scramjet.init/createFrame/encodeUrl/config/codec`.
- [ ] No `__uv$config`, `uvConfig =`, `new Ultraviolet`, `new BareClient`.
- [ ] No `BareMuxConnection`, `setTransport(`, `BroadcastChannel('bare-mux')`,
      `wisp:`, `libcurl…transport`, `epoxy…transport`.
- [ ] No `%hammerhead%`, `_rhs[A-Z]`, `rammerhead` in inline code.
- [ ] No `data-theme` / `fern-theme` / `"fern"` / `discord.gg/fern` inline.
- [ ] History stash (if used) does not match
      `window.__X = { k: history.pushState, k2: history.replaceState }` literally.

**DOM, globals and storage**

- [ ] No attributes `data-scramjet`, `data-baremux`, `data-hammerhead-*`,
      `data-uv-config`, `uv-iframe`.
- [ ] No globals `__uv$config`, `$scramjet`, `ScramjetController`, `BareMux`,
      `BareClient`, `BareMuxConnection`, `BareWebSocket`, `WorkerConnection`,
      `__bareMux`, `bareClient`, `$bare`.
- [ ] No localStorage keys beginning `__uv`, `uv-`, `ultraviolet-`, `bare-mux`,
      `baremux`, `rammerhead`, `rh-`, `scramjet`.

**Launcher shape / heuristics**

- [ ] `<title>`, meta description and keywords contain no proxy vocabulary.
- [ ] Static HTML has no proxy URL input, proxy checkbox, proxy form or
      "unblock"/"proxy" action text. Render post-load or keep behind a frame.
- [ ] Keep unique non-CDN external domains per page **under 8** (advancedNetwork
      adds +15 at 8, +20 at 10, +25 at 12, +30 at 15; it is score-only but feeds
      the aggregate).
- [ ] No `data:`/`blob:` iframes; no iframe URLs containing
      `?url=|site=|target=|destination=` (ad frames included!).
- [ ] Inline scripts stay below the advancedObfuscation thresholds: avoid many
      `_0x…` hex variables (30+), `atob/btoa` (8+), `eval` (3+), `new Function`
      (2+), `\xNN` escapes (50+), `location.href =` (5+), `String.fromCharCode`
      (5+). Score ≥ 20 is "detected".

---

## 8. Residual risks and limits

- **Active proxied session:** the controller prefix is `/jbbi9j/`; direct
  navigation to `https://lucideon.top/jbbi9j/<base64url(target)>` redirected
  to `/`, and the launcher is onboarding-gated, so an authenticated rewritten
  session was not reachable here. What the code and behaviour do establish:
  the Helper injects into every frame (`all_frames: true`), every detector
  input is a document-scoped fact (script URLs and contents, globals,
  attributes, storage keys, iframe URLs), and the runtime assets were already
  loaded in the measured page (service worker, Wisp transport, libcurl WASM,
  Scramjet client) without a triggering signal. No additional detector input
  is known that an active session would introduce. Confirm with onboarding
  credentials before making a hard guarantee.
- **WASM URL reputation:** the Agent's category database is not readable
  offline as plaintext. Domain-level blocking can still happen on a live
  deployment even with perfect content evasion. Only the Helper's JS-visible
  lists (`KNOWN_PROXY_DOMAINS`) were checked.
- **Mutation rescans:** the Helper rescans after DOM changes (5 s debounce).
  Clean at first paint is not clean after the UI renders.
- **Detection cache / behavioural retries:** repeated visits and cross-frame
  attribution can raise scores over time.
- **Corroboration rule:** two triggered tier-2 detectors flag at confidence 15.
  Keeping every detector at zero matters more than lowering one score.
- **Tier-1 is decisive:** one `ScramjetController` global or one `__uv$config`
  key on the top window is an instant flag, regardless of everything else.
- **Ad tech is noisy:** the only nonzero score observed came from a
  DoubleClick iframe parameter and external domain count, not from proxy
  behaviour. Ad-heavy pages can accumulate advancedNetwork score; keep domain
  counts low.

---

## 9. One-paragraph summary for the next session

You are hardening proxy launcher sites against Lightspeed's Helper content
detector. The winning pattern observed in the wild is: UA-gated educational
decoy, educational metadata even on the launcher, empty static shell with
JS-rendered UI, fully opaque asset/route names under an API-looking base path,
no proxy framework strings anywhere in URLs/inline code/attributes/storage/top
window, and the runtime isolated in a child context with its transport fetched
(not loaded as a named script) from benign paths. Verify with the audit script
in section 7 before shipping, and re-verify an active proxied session.
