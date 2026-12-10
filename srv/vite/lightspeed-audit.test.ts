import { expect, test } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditDistTree, formatAuditReport } from './lightspeed-audit';

// Fixture trees mirror the served dist shape: <dir>/app/index.html is the top
// document, everything .js/.mjs/.cjs under <dir> is a linked same-origin script.

async function makeDist(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'lightspeed-audit-'));
	await mkdir(join(dir, 'app'), { recursive: true });
	return dir;
}

async function writeDoc(
	dir: string,
	name: string,
	body: string
): Promise<void> {
	await writeFile(join(dir, 'app', name), body);
}

const CLEAN_HTML =
	'<!doctype html><html><head><title>app</title></head><body><script>globalThis.boot=1;</script></body></html>';

test('clean tree yields zero violations and counts setTransport( into reserved', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(dir, 'index.html', CLEAN_HTML);
		await writeFile(
			join(dir, 'app', 'sw.js'),
			'self.setTransport("https://transport.example/socket");self.setTransport("https://transport.example/socket2");'
		);
		await mkdir(join(dir, 'app', 'assets'), { recursive: true });
		await writeFile(
			join(dir, 'app', 'assets', 'chunk-deadbeef.js'),
			'export const boot=()=>client.setTransports([]);'
		);
		const report = await auditDistTree(dir);
		expect(report.violations).toEqual([]);
		const total = report.reserved.reduce(
			(sum, entry) => sum + entry.count,
			0
		);
		expect(total).toBe(3);
		expect(
			report.reserved.find(entry => entry.file.endsWith('sw.js'))?.count
		).toBe(2);
		expect(
			report.reserved.find(entry =>
				entry.file.endsWith('chunk-deadbeef.js')
			)?.count
		).toBe(1);
		expect(formatAuditReport(report)).toContain('no violations');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('a single fern source URL is below the T13 branch and lands in belowThreshold', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(
			dir,
			'index.html',
			'<!doctype html><html><body><script src="/assets/index-abc123.js"></script></body></html>'
		);
		const report = await auditDistTree(dir);
		// T13: one matching source URL alone scores 0 — it must not be a violation.
		expect(report.violations, JSON.stringify(report.violations)).toEqual(
			[]
		);
		expect(report.belowThreshold).toHaveLength(1);
		expect(report.belowThreshold[0]!.rule).toBe('fern-source');
		expect(report.belowThreshold[0]!.file).toContain('app');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('two fern-source hits plus one fern-inline hit stay below every T13 branch', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(
			dir,
			'index.html',
			CLEAN_HTML.replace(
				'<script>globalThis.boot=1;</script>',
				'<script>const t = "data-theme";</script>'
			)
		);
		await mkdir(join(dir, 'app', 'assets'), { recursive: true });
		await writeFile(
			join(dir, 'app', 'assets', 'chunk-deadbeef.js'),
			'const a = "/wisp/";const b = "https://cdn.example.net/wisp/relay";'
		);
		const report = await auditDistTree(dir);
		// 2 source signals + 1 inline signal crosses no T13 branch.
		expect(report.violations, JSON.stringify(report.violations)).toEqual(
			[]
		);
		expect(report.belowThreshold).toHaveLength(3);
		expect(
			report.belowThreshold.filter(h => h.rule === 'fern-source')
		).toHaveLength(2);
		expect(
			report.belowThreshold.filter(h => h.rule === 'fern-inline')
		).toHaveLength(1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('three distinct fern-source hits plus one inline hit cross a T13 branch', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(
			dir,
			'index.html',
			CLEAN_HTML.replace(
				'<script>globalThis.boot=1;</script>',
				'<script>const t = "data-theme";</script>'
			)
		);
		await mkdir(join(dir, 'app', 'assets'), { recursive: true });
		await writeFile(
			join(dir, 'app', 'assets', 'chunk-deadbeef.js'),
			'const a = "/assets/index-abc123.js";const b = "https://x.example/wisp/y";const c = "/cloaks/shield.png";'
		);
		const report = await auditDistTree(dir);
		const fern = report.violations.filter(v => v.rule === 'fern');
		expect(fern, JSON.stringify(report.violations)).toHaveLength(1);
		expect(fern[0]!.detail).toContain('3');
		expect(report.violations).toHaveLength(1);
		expect(
			report.belowThreshold.filter(h => h.rule.startsWith('fern'))
		).toHaveLength(0);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('wisp: inline hit is a baremux-code violation', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(
			dir,
			'index.html',
			'<!doctype html><html><body><script>const u = "wisp://host.example";</script></body></html>'
		);
		const report = await auditDistTree(dir);
		const hits = report.violations.filter(v => v.rule === 'baremux-code');
		expect(hits).toHaveLength(1);
		expect(report.violations).toHaveLength(1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('T11 history-stash object literal is a violation', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(
			dir,
			'index.html',
			'<!doctype html><html><body><script>window.__nh = { ps: history.pushState, rs: history.replaceState };</script></body></html>'
		);
		const report = await auditDistTree(dir);
		const hits = report.violations.filter(v => v.rule === 'history-stash');
		expect(hits).toHaveLength(1);
		expect(report.violations).toHaveLength(1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('wss: and data: literals in script text do not feed the URL detectors', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(dir, 'index.html', CLEAN_HTML);
		await mkdir(join(dir, 'app', 'assets'), { recursive: true });
		await writeFile(
			join(dir, 'app', 'assets', 'chunk-deadbeef.js'),
			'const socket = "wss://host.example/wisp/";const icon = "data:image/png;base64,AAAA";'
		);
		const report = await auditDistTree(dir);
		// The load-bearing /wisp/ WebSocket path must not fire fern-source: a
		// WebSocket endpoint is never a script source or frame src in §7.1's model.
		expect(report.violations, JSON.stringify(report.violations)).toEqual(
			[]
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('script-text .src = assignments are iframe-scoped', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(
			dir,
			'index.html',
			'<!doctype html><html><body><script>' +
				'const icon = document.createElement("img"); icon.src = "data:image/png;base64,AAAA";' +
				'const overlay = document.createElement("iframe"); overlay.src = "blob:https://x.example/y";' +
				'theFrame.src = "data:text/html,hi";' +
				'</script></body></html>'
		);
		const report = await auditDistTree(dir);
		// img/icon assignments never fire; createElement("iframe") receivers and
		// explicitly frame-named receivers do.
		const scheme = report.violations.filter(
			v => v.rule === 'iframe-scheme'
		);
		expect(scheme, JSON.stringify(report.violations)).toHaveLength(2);
		expect(report.violations).toHaveLength(2);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('new Image receivers are excluded from the iframe rules', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(
			dir,
			'index.html',
			'<!doctype html><html><body><script>' +
				'const img = new Image(); img.src = "data:image/gif;base64,AAAA";' +
				'var icon = new Image; icon.src = "data:image/svg+xml;charset=utf-8,";' +
				'const player = document.createElement("iframe"); player.src = "blob:https://x.example/y";' +
				'</script></body></html>'
		);
		const report = await auditDistTree(dir);
		// The Image receiver's data: assignment must not fire; the genuine
		// createElement("iframe") receiver's blob: assignment must.
		const scheme = report.violations.filter(
			v => v.rule === 'iframe-scheme'
		);
		expect(scheme, JSON.stringify(report.violations)).toHaveLength(1);
		expect(scheme[0]!.detail).toContain('blob:');
		expect(report.violations).toHaveLength(1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('blob: iframe src is a violation', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(
			dir,
			'index.html',
			'<!doctype html><html><body><iframe src="blob:https://example.example/xyz"></iframe></body></html>'
		);
		const report = await auditDistTree(dir);
		const hits = report.violations.filter(v => v.rule === 'iframe-scheme');
		expect(hits).toHaveLength(1);
		expect(report.violations).toHaveLength(1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('nine unique non-CDN external domains in the top document breach the budget', async () => {
	const dir = await makeDist();
	try {
		const srcs = Array.from(
			{ length: 9 },
			(_, i) =>
				`<script src="https://host${i}.example.net/app.js"></script>`
		).join('');
		await writeDoc(
			dir,
			'index.html',
			`<!doctype html><html><body>${srcs}</body></html>`
		);
		const report = await auditDistTree(dir);
		const hits = report.violations.filter(
			v => v.rule === 'external-domain-budget'
		);
		expect(hits).toHaveLength(1);
		expect(hits[0]!.detail).toContain('9');
		expect(report.violations).toHaveLength(1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('31 _0x variables in a top-document inline script breach the obfuscation counter', async () => {
	const dir = await makeDist();
	try {
		const vars = Array.from(
			{ length: 31 },
			(_, i) => `const _0x${i.toString(16).padStart(2, '0')}=${i};`
		).join('');
		await writeDoc(
			dir,
			'index.html',
			`<!doctype html><html><body><script>${vars}</script></body></html>`
		);
		const report = await auditDistTree(dir);
		const hits = report.violations.filter(
			v => v.rule === 'advanced-obfuscation'
		);
		expect(hits).toHaveLength(1);
		expect(hits[0]!.detail).toContain('_0x');
		expect(report.violations).toHaveLength(1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('localStorage.setItem with a detector-prefixed key is a storage violation', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(
			dir,
			'index.html',
			'<!doctype html><html><body><script>localStorage.setItem("scramjet-x", "1");</script></body></html>'
		);
		const report = await auditDistTree(dir);
		const hits = report.violations.filter(v => v.rule === 'storage');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.detail).toContain('scramjet-x');
		expect(report.violations).toHaveLength(1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('iframe URLs carrying ?url= parameters are violations', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(
			dir,
			'index.html',
			'<!doctype html><html><body><iframe src="https://ads.example.net/frame?r=1&url=https%3A%2F%2Ftarget.example"></iframe></body></html>'
		);
		const report = await auditDistTree(dir);
		const hits = report.violations.filter(
			v => v.rule === 'iframe-url-param'
		);
		expect(hits).toHaveLength(1);
		expect(report.violations).toHaveLength(1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('landing.html and root index.html inside dist are scanned as documents', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(dir, 'index.html', CLEAN_HTML);
		await writeFile(
			join(dir, 'landing.html'),
			'<!doctype html><html><body><script src="/assets/main-abc123.js"></script></body></html>'
		);
		await writeFile(
			join(dir, 'index.html'),
			'<!doctype html><html><body><iframe src="data:text/html,hi"></iframe></body></html>'
		);
		const report = await auditDistTree(dir);
		// landing.html's lone fern-source URL is below the T13 branch: visible in
		// belowThreshold, not a violation. The root index.html data: iframe fires.
		expect(
			report.belowThreshold.some(
				h => h.rule === 'fern-source' && h.file.endsWith('landing.html')
			)
		).toBe(true);
		expect(
			report.violations.some(
				v =>
					v.rule === 'iframe-scheme' &&
					v.file.endsWith('index.html') &&
					!v.file.includes('app')
			)
		).toBe(true);
		expect(report.violations).toHaveLength(1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('a secondary document (landing.html) breaching the domain budget fires with its own file', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(dir, 'index.html', CLEAN_HTML);
		const srcs = Array.from(
			{ length: 9 },
			(_, i) =>
				`<script src="https://host${i}.example.net/app.js"></script>`
		).join('');
		await writeFile(
			join(dir, 'landing.html'),
			`<!doctype html><html><body>${srcs}</body></html>`
		);
		const report = await auditDistTree(dir);
		const hits = report.violations.filter(
			v => v.rule === 'external-domain-budget'
		);
		// The budget runs per served top document, not only on the shell:
		// landing.html's 9 non-CDN domains must fire, attributed to landing.html.
		expect(hits, JSON.stringify(report.violations)).toHaveLength(1);
		expect(hits[0]!.file).toBe('landing.html');
		expect(hits[0]!.detail).toContain('9');
		expect(report.violations).toHaveLength(1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('31 _0x variables in a secondary document inline script breach the obfuscation counter', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(dir, 'index.html', CLEAN_HTML);
		const vars = Array.from(
			{ length: 31 },
			(_, i) => `const _0x${i.toString(16).padStart(2, '0')}=${i};`
		).join('');
		await writeFile(
			join(dir, 'landing.html'),
			`<!doctype html><html><body><script>${vars}</script></body></html>`
		);
		const report = await auditDistTree(dir);
		const hits = report.violations.filter(
			v => v.rule === 'advanced-obfuscation'
		);
		// The counters run per served top document, not only on the shell.
		expect(hits, JSON.stringify(report.violations)).toHaveLength(1);
		expect(hits[0]!.file).toBe('landing.html');
		expect(hits[0]!.detail).toContain('_0x');
		expect(report.violations).toHaveLength(1);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('secondary documents below every per-document threshold stay clean', async () => {
	const dir = await makeDist();
	try {
		await writeDoc(dir, 'index.html', CLEAN_HTML);
		const srcs = Array.from(
			{ length: 7 },
			(_, i) =>
				`<script src="https://host${i}.example.net/app.js"></script>`
		).join('');
		const vars = Array.from(
			{ length: 29 },
			(_, i) => `const _0x${i.toString(16).padStart(2, '0')}=${i};`
		).join('');
		await writeFile(
			join(dir, 'landing.html'),
			`<!doctype html><html><body>${srcs}<script>${vars}</script></body></html>`
		);
		await writeFile(join(dir, 'index.html'), CLEAN_HTML);
		const report = await auditDistTree(dir);
		// 7 non-CDN domains (≤ budget) and 29 _0x vars (< threshold): clean.
		expect(report.violations, JSON.stringify(report.violations)).toEqual([]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('missing top document throws instead of auditing an empty tree', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'lightspeed-audit-empty-'));
	try {
		await expect(auditDistTree(dir)).rejects.toThrow(/app\/index\.html/i);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
