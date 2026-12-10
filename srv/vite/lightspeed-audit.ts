import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

// Static Lightspeed Helper audit gate.
// Pattern constants below are copied VERBATIM from the Lightspeed Helper
// 1.5.4.1796327826 audit script in docs/evasion-handoff-2026-12-09.md §7.1
// ("Browser audit script") and the history-stash regex from §T11
// ("Native history stash with renamed keys"). Do not simplify, reorder or
// "improve" them: the whole point of this gate is to test the built output
// against the exact regex sets the Helper ships.
//
// The built output is supposed to be fully scrubbed, so ANY hit of any
// pattern in any scanned file is a violation — with one reserved allowlist:
// `setTransport(`/`setTransports(` occurrences are counted into
// `report.reserved` instead (the only permitted baremux-pattern kind).

export interface Violation {
	rule: string;
	file: string;
	detail: string;
}

export interface ReservedUse {
	name: string;
	count: number;
	file: string;
}

export interface BelowThresholdHit {
	rule: string;
	file: string;
	detail: string;
}

export interface AuditReport {
	violations: Violation[];
	reserved: ReservedUse[];
	belowThreshold: BelowThresholdHit[];
}

// --- VERBATIM BEGIN: docs/evasion-handoff-2026-12-09.md §7.1 (Helper 1.5.4.1796327826) ---
const FERN_SOURCE = [
	/js\.rev\.iq\/fern\.best/i,
	/\/assets\/(?:main|index)-[^/?#]+\.js(?:$|[?#])/i,
	/\/assets\/(?:setup|proxy|transport)-[^/?#]+\.js(?:$|[?#])/i,
	/\/(?:scramjet|wisp|baremux|epoxy)\//i,
	/cdn\.jsdelivr\.net\/gh\/[^/?#]+\/[^/?#]+@[^/?#]+\/(?:[^/?#]+\/)*_next\/static\//i,
	/cdn\.jsdelivr\.net\/gh\/[^/?#]+\/[^/?#]+@[^/?#]+\/(?:[^/?#]+\/)*p(?:ing)?\.txt(?:$|[?#])/i,
	/\/cloaks\/[^/?#]+\.(?:png|svg|webp|ico|jpe?g)(?:$|[?#])/i,
	/\/fernleaf(?:-\d+)?\.png(?:$|[?#])/i,
	/discord\.gg\/fern(?:$|[\/?#])/i,
	/\/[a-z0-9]{3,8}\/[a-z0-9]{3,8}\.all\.js(?:$|[?#])/i,
	/\bfern\.best\b/i
];
const FERN_INLINE = [
	/fern-theme/i,
	/data-theme/i,
	/["']data-["']\s*\+\s*["']theme["']/,
	/setAttribute\(\s*['"]data-theme['"]/i,
	/['"]fern['"]/i,
	/["'][A-Za-z0-9+\/]{8,16}={0,2}\.[A-Za-z0-9+\/]{120,}/,
	/discord\.gg\/fern\b/i
];
const SCRAMJET_URL = [
	/\/scram\//i,
	/\/scramjet/i,
	/scramjet\.wasm/i,
	/scramjet\.all\.js/i,
	/scramjet\.worker\.js/i,
	/scramjet\.shared\.js/i,
	/scramjet\.codecs/i
];
const SCRAMJET_CODE = [
	/ScramjetController/,
	/scramjet\.init\s*\(/,
	/scramjet\.createFrame\s*\(/,
	/scramjet\.encodeUrl/,
	/\$scramjet/,
	/scramjet\.config/i,
	/scramjet\.codec/i
];
const BARE_URL = [
	/\/baremux\//i,
	/\/bare-mux\//i,
	/baremux\/worker\.js/i,
	/\/libcurl\//i,
	/\/epoxy\//i,
	/bare\.cjs/i,
	/bare-mux\.js/i,
	/libcurl\.js/i,
	/epoxy\.js/i
];
const BARE_CODE = [
	/BareMux\.BareMuxConnection/,
	/new\s+BareMux\.BareClient/,
	/setTransport\s*\(/,
	/BroadcastChannel\s*\(\s*['"]bare-mux['"]\s*\)/,
	/wisp:/,
	/bare-mux/,
	/BareMuxConnection/,
	/libcurl.*transport/i,
	/epoxy.*transport/i
];
const RAM_URL = [
	/\/rammerhead/i,
	/rammerhead\.js/i,
	/hammerhead\.js/i,
	/\/task\.js/i,
	/\/api\/dictionary/i,
	/binary-person\.dev/i,
	/testcafe-hammerhead/i
];
const RAM_CODE = [
	/window\["%hammerhead%"\]/,
	/window\['%hammerhead%'\]/,
	/_rhs[A-Z]/,
	/testcafe-hammerhead/,
	/cloudflare-bulldozer/,
	/rammerhead/i,
	/hammerheadProcessed/
];
const UV_URL = [
	/uv\.config\.js/i,
	/uv\.bundle\.js/i,
	/uv\.sw\.js/i,
	/uv\.handler\.js/i,
	/uv\.sw-handler\.js/i
];
const UV_CODE = [
	/__uv\$/,
	/uvConfig\s*=/,
	/new\s+BareClient/,
	/new\s+Ultraviolet\b/,
	/@titaniumnetwork-dev\/ultraviolet/i,
	/__uv\$config/
];
const STORAGE = [
	/^__uv/,
	/^uv[-_]/i,
	/^ultraviolet[-_]/i,
	/bare[-_]?client/i,
	/bare[-_]?mux[-_]?path/i,
	/^bare-mux/i,
	/^baremux/i,
	/^rammerhead/i,
	/^rh[-_]/i,
	/^scramjet/i
];
// --- VERBATIM END ---

// T13 branch anchors, taken from the verbatim FERN_SOURCE set above (never
// re-spelled): the js.rev.iq/fern.best URL and the obfuscated-chunk scheme.
const FERN_JS_REV_IQ = FERN_SOURCE[0]!; // /js\.rev\.iq\/fern\.best/i
const FERN_CHUNK_SCHEME = FERN_SOURCE[9]!; // /\/[a-z0-9]{3,8}\/[a-z0-9]{3,8}\.all\.js(?:$|[?#])/i

// --- VERBATIM BEGIN: docs/evasion-handoff-2026-12-09.md §T11 (NATIVE_HISTORY_STASH detector) ---
const HISTORY_STASH =
	/\bwindow\.__[A-Za-z][A-Za-z0-9]{1,15}\s*=\s*(?:window\.__[A-Za-z][A-Za-z0-9]{1,15}\s*\|\|\s*)?\{\s*[A-Za-z_$][\w$]*\s*:\s*history\.(?:pushState\s*,\s*[A-Za-z_$][\w$]*\s*:\s*history\.replaceState|replaceState\s*,\s*[A-Za-z_$][\w$]*\s*:\s*history\.pushState)\s*\}/;
// --- VERBATIM END ---

// The reserved allowlist: the only baremux-pattern kind that is permitted in
// served output. Counted per file into `reserved`, never reported as a hit.
const SET_TRANSPORT = /setTransports?\s*\(/g;

// advancedObfuscation thresholds (handoff §7.2 "Launcher shape / heuristics").
// Applied to EVERY served top document's inline scripts (spec §3.4).
const OBFUSCATION_COUNTERS: {
	name: string;
	threshold: number;
	pattern: RegExp;
	unique?: boolean;
}[] = [
	{
		name: '_0x variables',
		threshold: 30,
		pattern: /_0x[a-f0-9]+/gi,
		unique: true
	},
	{ name: 'atob/btoa', threshold: 8, pattern: /atob|btoa/gi },
	{ name: 'eval(', threshold: 3, pattern: /\beval\s*\(/g },
	{ name: 'new Function', threshold: 2, pattern: /new\s+Function/g },
	{ name: '\\xNN escapes', threshold: 50, pattern: /\\x[0-9a-fA-F]{2}/g },
	{ name: 'location.href =', threshold: 5, pattern: /location\.href\s*=/g },
	{
		name: 'String.fromCharCode',
		threshold: 5,
		pattern: /String\.fromCharCode/g
	}
];

// Unique non-CDN external domains per served top document must stay under 8
// (handoff §7.2: advancedNetwork adds +15 at 8, +20 at 10, …; spec §3.4).
const MAX_EXTERNAL_DOMAINS = 7;

// CDN exemption list for the domain budget (handoff §7.1 hints + §7.2
// "ad-supported consumer web app" blending note).
const CDN_DOMAINS = [
	'googletagmanager.com',
	'google-analytics.com',
	'fonts.googleapis.com',
	'fonts.gstatic.com',
	'cdn.tailwindcss.com',
	'cdn.jsdelivr.net',
	'unpkg.com'
];
const CDN_DOMAIN_EXTRA = /(^|\.)doubleclick\.net$/;

function isCdnDomain(host: string): boolean {
	const normalized = host.toLowerCase();
	return (
		CDN_DOMAINS.some(
			domain => normalized === domain || normalized.endsWith(`.${domain}`)
		) || CDN_DOMAIN_EXTRA.test(normalized)
	);
}

// Per-document gate: the advancedObfuscation counters (over the document's
// inline scripts) plus the external-domain budget (over its src/href URL
// attributes), applied to EVERY served top document in docPaths — spec §3.4:
// "unique non-CDN external domains per top document". Violations carry the
// document they came from.
function auditTopDocument(html: string, file: string, violations: Violation[]) {
	// advancedObfuscation counters: this document's inline scripts.
	const inline = inlineScripts(html).join('\n');
	for (const counter of OBFUSCATION_COUNTERS) {
		const count = counter.unique
			? new Set(
					inline.match(
						new RegExp(counter.pattern.source, counter.pattern.flags)
					) ?? []
				).size
			: countMatches(counter.pattern, inline);
		if (count >= counter.threshold)
			violations.push({
				rule: 'advanced-obfuscation',
				file,
				detail: `${counter.name}: ${count} (threshold ${counter.threshold - 1}+)`
			});
	}

	// External-domain budget: unique non-CDN domains reachable from this
	// document (script srcs, link hrefs, preconnects, iframe srcs).
	const domains = new Set<string>();
	for (const value of html.matchAll(
		/\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
	)) {
		const url = value[1] ?? value[2] ?? '';
		const absolute = url.match(/^https?:\/\//i);
		if (!absolute) continue;
		try {
			domains.add(new URL(url).hostname.toLowerCase());
		} catch {
			/* malformed URL literal: not a domain signal */
		}
	}
	const external = [...domains].filter(host => !isCdnDomain(host));
	if (external.length > MAX_EXTERNAL_DOMAINS) {
		violations.push({
			rule: 'external-domain-budget',
			file,
			detail: `${external.length} unique non-CDN external domains (budget ${MAX_EXTERNAL_DOMAINS}): ${external.join(', ')}`
		});
	}
}

// Strict URL detectors: any hit is a violation. Fern URL hits are aggregated
// against the T13 scoring branches instead (see FERN_BRANCHES below).
const URL_DETECTORS: { rule: string; patterns: RegExp[] }[] = [
	{ rule: 'scramjet-url', patterns: SCRAMJET_URL },
	{ rule: 'baremux-url', patterns: BARE_URL },
	{ rule: 'rammerhead-url', patterns: RAM_URL },
	{ rule: 'uv-url', patterns: UV_URL }
];

// Strict code detectors: any hit is a violation. Fern inline hits are
// aggregated against the T13 scoring branches instead (see FERN_BRANCHES below).
const CODE_DETECTORS: { rule: string; patterns: RegExp[] }[] = [
	{ rule: 'scramjet-code', patterns: SCRAMJET_CODE },
	// setTransport( is reserved (counted, not a violation) — it is the one
	// baremux pattern kind the served documents are allowed to contain.
	{
		rule: 'baremux-code',
		patterns: BARE_CODE.filter(
			pattern => pattern.source !== 'setTransport\\s*\\('
		)
	},
	{ rule: 'rammerhead-code', patterns: RAM_CODE },
	{ rule: 'uv-code', patterns: UV_CODE }
];

function firstMatch(pattern: RegExp, text: string): string | undefined {
	const global = new RegExp(
		pattern.source,
		pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
	);
	const match = global.exec(text);
	return match?.[0];
}

function countMatches(pattern: RegExp, text: string): number {
	const global = new RegExp(
		pattern.source,
		pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
	);
	return [...text.matchAll(global)].length;
}

// Detector-visible URL string literal: an http(s) URL or a relative URL
// (absolute path, protocol-relative //, or ./ ../ dotted form) — the shapes
// the Helper actually collects as script sources / resources / frame srcs in
// §7.1. WebSocket (wss:/ws:) and data: endpoints are never script sources or
// frame srcs in that model, so they are excluded here; this keeps the
// load-bearing /wisp/ WebSocket path from firing fern-source on a value the
// Helper never sees.
function looksLikeUrl(value: string): boolean {
	return (
		/^https?:\/\//i.test(value) ||
		/^(?:\/\/|\/(?!\/)|\.{1,2}\/)\S*$/i.test(value)
	);
}

// Inline (src-less) script bodies of an HTML document.
function inlineScripts(html: string): string[] {
	const bodies: string[] = [];
	for (const match of html.matchAll(
		/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
	)) {
		if (/\bsrc\s*=/i.test(match[1]!)) continue;
		bodies.push(match[2] ?? '');
	}
	return bodies;
}

// String-literal scanners. The bodies use unambiguous alternation
// (`\\[\s\S]` consumes an escape pair; the negated class cannot consume a
// backslash), so scanning large minified bundles stays linear instead of
// backtracking exponentially.
const JS_STRING_LITERAL =
	/"((?:\\[\s\S]|[^\\"]){0,400})"|'((?:\\[\s\S]|[^\\']){0,400})'|`((?:\\[\s\S]|[^\\`]){0,400})`/g;
const SRC_ASSIGNMENT =
	/\.\s*src\s*=\s*(?:"((?:\\[\s\S]|[^\\"])*)"|'((?:\\[\s\S]|[^\\'])*)'|`((?:\\[\s\S]|[^\\`])*)`)/g; // receiver resolved by scriptIframeSrcs
const SET_ITEM_CALL =
	/\.setItem\(\s*(?:"((?:\\[\s\S]|[^\\"])*)"|'((?:\\[\s\S]|[^\\'])*)'|`((?:\\[\s\S]|[^\\`])*)`)/g;

// iframe/frame src values from <iframe>/<frame> TAG attributes in documents.
// (Report-only context, but data:/blob:/?url= rules are violations per the
// handoff.)
function docIframeSrcs(html: string): string[] {
	const srcs: string[] = [];
	for (const tag of html.matchAll(/<(?:iframe|frame)\b[^>]*>/gi)) {
		const src = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag[0]);
		if (src) srcs.push(src[1] ?? src[2] ?? '');
	}
	return srcs.filter(Boolean);
}

// Script-text iframe srcs, scoped to iframe/frame receivers only. Vendored
// code assigns data:image URIs to img/canvas/icon elements; those are not
// iframes and must not fire the iframe rules. A `.src =` assignment counts
// when the receiver is explicitly iframe/frame-named (el.iframe.src,
// theFrame.src) or its base identifier was created via
// createElement("iframe"/"frame") in the same text — UNLESS the receiver
// variable is locally initialized from `new Image(`, which marks it as an
// image/canvas probe regardless of its name.
function scriptIframeSrcs(text: string): string[] {
	const created = new Set<string>();
	for (const match of text.matchAll(
		/([\w$]+)\s*=\s*[\w$.]*createElement\s*\(\s*['"](iframe|frame)['"]/gi
	)) {
		created.add(match[1]!);
	}
	// new Image( initialization: declaration keyword optional so minified
	// `r=new Image` assignments are caught as well as const/let/var forms; the
	// constructor call's parentheses are optional too (minified code emits
	// `new Image;`), with a word boundary so `new Images` cannot match.
	const imageReceivers = new Set<string>();
	for (const match of text.matchAll(
		/(?:\b(?:const|let|var)\s+)?([\w$]+)\s*=\s*new\s+Image\b/g
	)) {
		imageReceivers.add(match[1]!);
	}
	const srcs: string[] = [];
	for (const match of text.matchAll(SRC_ASSIGNMENT)) {
		const before = text.slice(Math.max(0, match.index! - 140), match.index);
		const receiver = /(?:^|[^\w$.])([\w$]+(?:\.[\w$]+)*)$/.exec(
			before
		)?.[1];
		if (!receiver) continue;
		const segments = receiver.split('.');
		const base = segments[segments.length - 1]!;
		if (imageReceivers.has(segments[0]!)) continue;
		if (/(?:iframe|frame)$/i.test(base) || created.has(segments[0]!))
			srcs.push(match[1] ?? match[2] ?? match[3] ?? '');
	}
	return srcs;
}

// Storage surface: `.setItem(` calls whose first argument is a string literal.
function storageKeys(text: string): string[] {
	const keys: string[] = [];
	for (const call of text.matchAll(SET_ITEM_CALL)) {
		keys.push(call[1] ?? call[2] ?? call[3] ?? '');
	}
	return keys;
}

export async function auditDistTree(dir: string): Promise<AuditReport> {
	async function walk(current: string): Promise<string[]> {
		const files: string[] = [];
		for (const entry of await readdir(current, { withFileTypes: true })) {
			const path = join(current, entry.name);
			if (entry.isDirectory()) files.push(...(await walk(path)));
			else if (entry.isFile()) files.push(path);
		}
		return files.sort();
	}

	const violations: Violation[] = [];
	const reserved: ReservedUse[] = [];
	const belowThreshold: BelowThresholdHit[] = [];
	const rel = (path: string) => relative(dir, path);

	const topDoc = join(dir, 'app', 'index.html');
	const docPaths = [
		topDoc,
		join(dir, 'landing.html'),
		join(dir, 'index.html')
	].filter(Boolean);
	// The top document is REQUIRED (every other docPaths entry is optional);
	// its text is consumed below through docTexts.
	await readFile(topDoc, 'utf8').catch(() => {
		throw new Error(
			`Lightspeed audit: top document not found (expected app/index.html under ${dir})`
		);
	});

	const scriptPaths = (await walk(dir)).filter(path =>
		/\.(?:js|mjs|cjs)$/.test(path)
	);
	const docTexts = await Promise.all(
		docPaths.map(path => readFile(path, 'utf8').catch(() => null))
	);

	// Every scanned text: documents (raw) + script files (raw).
	const allTexts: { file: string; text: string }[] = [];
	docPaths.forEach((path, index) => {
		if (docTexts[index] !== null)
			allTexts.push({ file: rel(path), text: docTexts[index]! });
	});
	for (const path of scriptPaths)
		allTexts.push({ file: rel(path), text: await readFile(path, 'utf8') });

	// Script text corpus: inline (src-less) script bodies of documents + script
	// files. Code detector sets, the T11 history-stash regex and the reserved
	// setTransport( counter run over this corpus (mirrors §7.1's `inline`).
	const scriptTexts: { file: string; text: string }[] = allTexts.filter(
		entry => /\.(?:js|mjs|cjs)$/.test(entry.file)
	);
	docPaths.forEach((path, index) => {
		const html = docTexts[index];
		if (html === null) return;
		for (const body of inlineScripts(html))
			scriptTexts.push({ file: rel(path), text: body });
	});

	// URL values, mirroring §7.1's `urls` (scriptSrcs + resources + frames):
	// src/href attribute values in documents, plus URL-shaped string literals
	// in script text (bundled chunk import paths count as resources).
	const urlValues: { file: string; value: string }[] = [];
	docPaths.forEach((path, index) => {
		const html = docTexts[index];
		if (html === null) return;
		for (const attribute of html.matchAll(
			/\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
		)) {
			const value = attribute[1] ?? attribute[2] ?? '';
			if (value) urlValues.push({ file: rel(path), value });
		}
	});
	for (const { file, text } of scriptTexts) {
		for (const literal of text.matchAll(JS_STRING_LITERAL)) {
			const value = literal[1] ?? literal[2] ?? literal[3] ?? '';
			if (looksLikeUrl(value)) urlValues.push({ file, value });
		}
	}

	for (const { rule, patterns } of URL_DETECTORS) {
		for (const { file, value } of urlValues) {
			for (const pattern of patterns) {
				if (pattern.test(value))
					violations.push({
						rule,
						file,
						detail: `/${pattern.source}/ matched ${JSON.stringify(value.slice(0, 140))}`
					});
			}
		}
	}

	for (const { rule, patterns } of CODE_DETECTORS) {
		for (const { file, text } of scriptTexts) {
			for (const pattern of patterns) {
				const hit = firstMatch(pattern, text);
				if (hit !== undefined)
					violations.push({
						rule,
						file,
						detail: `/${pattern.source}/ matched ${JSON.stringify(hit.slice(0, 140))}`
					});
			}
		}
	}

	// Fern (T13 branch scoring) — docs/evasion-handoff-2026-12-09.md §T13.
	// The Helper's `detectScriptFingerprints` only scores Fern when the counts
	// cross one of its branches; a lone source URL scores 0. Below-branch hits
	// are recorded in `belowThreshold` (counted, visible, NOT violations).
	// Signals count DISTINCT pattern matches (a pattern hitting the same value
	// twice counts once); fern-source hits are deduped per (pattern, value),
	// fern-inline hits per (pattern, matched text) across the audited tree.
	const fernSourceHits: { pattern: RegExp; file: string; value: string }[] =
		[];
	const fernInlineHits: { pattern: RegExp; file: string; hit: string }[] = [];
	for (const { file, value } of urlValues) {
		for (const pattern of FERN_SOURCE) {
			if (!pattern.test(value)) continue;
			const key = `${pattern.source}|${value}`;
			if (
				fernSourceHits.some(
					hit => `${hit.pattern.source}|${hit.value}` === key
				)
			)
				continue;
			fernSourceHits.push({ pattern, file, value });
		}
	}
	for (const { file, text } of scriptTexts) {
		for (const pattern of FERN_INLINE) {
			const hit = firstMatch(pattern, text);
			if (hit === undefined) continue;
			const key = `${pattern.source}|${hit}`;
			if (
				fernInlineHits.some(
					entry => `${entry.pattern.source}|${entry.hit}` === key
				)
			)
				continue;
			fernInlineHits.push({ pattern, file, hit });
		}
	}
	const sourceSignals = new Set(
		fernSourceHits.map(hit => `${hit.pattern.source}|${hit.value}`)
	).size;
	const inlineSignals = new Set(
		fernInlineHits.map(hit => `${hit.pattern.source}|${hit.hit}`)
	).size;
	const combinedSignals = sourceSignals + inlineSignals;
	const strongAnchor = fernSourceHits.some(
		hit =>
			FERN_JS_REV_IQ.test(hit.value) || FERN_CHUNK_SCHEME.test(hit.value)
	);
	// T13 exact branches: +55 (source ≥ 3 AND inline ≥ 1), +50 (source ≥ 1 AND
	// inline ≥ 3), +45 (source ≥ 3 AND a js.rev.iq/fern.best URL OR the
	// obfuscated-chunk scheme matched, AND combined ≥ 4); otherwise 0.
	const fernBranchCrossed =
		(sourceSignals >= 3 && inlineSignals >= 1) ||
		(sourceSignals >= 1 && inlineSignals >= 3) ||
		(sourceSignals >= 3 && strongAnchor && combinedSignals >= 4);
	if (fernBranchCrossed) {
		violations.push({
			rule: 'fern',
			file: rel(topDoc),
			detail: `T13 fern branch crossed: ${sourceSignals} distinct source signal(s), ${inlineSignals} distinct inline signal(s) across the audited tree`
		});
	} else {
		for (const hit of fernSourceHits)
			belowThreshold.push({
				rule: 'fern-source',
				file: hit.file,
				detail: `/${hit.pattern.source}/ matched ${JSON.stringify(hit.value.slice(0, 140))}`
			});
		for (const hit of fernInlineHits)
			belowThreshold.push({
				rule: 'fern-inline',
				file: hit.file,
				detail: `/${hit.pattern.source}/ matched ${JSON.stringify(hit.hit.slice(0, 140))}`
			});
	}

	// T11 history-stash detector, over all script text.
	for (const { file, text } of scriptTexts) {
		const hit = firstMatch(HISTORY_STASH, text);
		if (hit !== undefined)
			violations.push({
				rule: 'history-stash',
				file,
				detail: `history-stash object literal ${JSON.stringify(hit.slice(0, 140))}`
			});
	}

	// Reserved allowlist: setTransport(/setTransports( occurrences per file.
	for (const { file, text } of scriptTexts) {
		const count = countMatches(SET_TRANSPORT, text);
		if (count > 0) reserved.push({ name: 'setTransport(', count, file });
	}

	// Storage surface: detector-prefixed string-literal setItem keys.
	for (const { file, text } of allTexts) {
		for (const key of storageKeys(text)) {
			for (const pattern of STORAGE) {
				if (pattern.test(key)) {
					violations.push({
						rule: 'storage',
						file,
						detail: `setItem key ${JSON.stringify(key)} matches /${pattern.source}/`
					});
					break;
				}
			}
		}
	}

	// iframes: data:/blob: schemes and ?url=|site=|target=|destination= params.
	docPaths.forEach((path, index) => {
		const html = docTexts[index];
		if (html === null) return;
		for (const src of docIframeSrcs(html)) {
			if (/^(?:data:|blob:)/i.test(src))
				violations.push({
					rule: 'iframe-scheme',
					file: rel(path),
					detail: `iframe src ${JSON.stringify(src)}`
				});
			if (/[?&](?:url|site|target|destination)=/i.test(src))
				violations.push({
					rule: 'iframe-url-param',
					file: rel(path),
					detail: `iframe src ${JSON.stringify(src)}`
				});
		}
	});
	for (const { file, text } of scriptTexts) {
		for (const src of scriptIframeSrcs(text)) {
			if (/^(?:data:|blob:)/i.test(src))
				violations.push({
					rule: 'iframe-scheme',
					file,
					detail: `iframe.src assignment ${JSON.stringify(src)}`
				});
			if (/[?&](?:url|site|target|destination)=/i.test(src))
				violations.push({
					rule: 'iframe-url-param',
					file,
					detail: `iframe.src assignment ${JSON.stringify(src)}`
				});
		}
	}

	// advancedObfuscation counters + external-domain budget: EVERY served top
	// document in docPaths (the shell, landing.html and the dist-root
	// index.html); violations carry the document they came from.
	docPaths.forEach((path, index) => {
		const html = docTexts[index];
		if (html === null) return;
		auditTopDocument(html, rel(path), violations);
	});

	return { violations, reserved, belowThreshold };
}

export function formatAuditReport(report: AuditReport): string {
	const lines: string[] = [];
	if (report.violations.length === 0)
		lines.push('Lightspeed audit: no violations.');
	else {
		lines.push(
			`Lightspeed audit: ${report.violations.length} violation(s):`
		);
		for (const violation of report.violations)
			lines.push(
				`  [${violation.rule}] ${violation.file}: ${violation.detail}`
			);
	}
	if (report.reserved.length > 0) {
		lines.push(
			`Reserved setTransport(/setTransports( uses: ${report.reserved.reduce((sum, entry) => sum + entry.count, 0)}`
		);
		for (const entry of report.reserved)
			lines.push(`  ${entry.count} × ${entry.file}`);
	}
	if (report.belowThreshold.length > 0) {
		lines.push(
			`Below T13 fern branch (counted, not violations): ${report.belowThreshold.length}`
		);
		for (const hit of report.belowThreshold)
			lines.push(`  [${hit.rule}] ${hit.file}: ${hit.detail}`);
	}
	return lines.join('\n');
}
