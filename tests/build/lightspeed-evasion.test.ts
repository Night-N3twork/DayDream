import { expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
	auditDistTree,
	formatAuditReport
} from '../../srv/vite/lightspeed-audit';

// Dist-level Lightspeed evasion gate: the BUILT output must produce zero hits
// against the Lightspeed Helper 1.5.4.1796327826 detector patterns (handoff
// §7.1/T11). Skips — never passes vacuously — when the dist has not been built.

// Vitest runs from the repo root (same precedent as tests/decoy-gate.test.ts).
const distDir = join(process.cwd(), 'dist');
const distAppIndex = join(distDir, 'app', 'index.html');

it('built dist carries zero Lightspeed Helper detector hits', async ctx => {
	if (!existsSync(distAppIndex)) {
		ctx.skip(
			`dist/app/index.html not found — build the project first (npm run build); dist-level Lightspeed audit skipped`
		);
	}
	const report = await auditDistTree(distDir);
	// Any baremux-pattern hit kind other than setTransport( is already enforced
	// as a violation inside auditDistTree; here we assert the full scrub. The
	// gate FAILS (never downgrades to a skip) while the on-disk dist carries
	// detector hits: it verifies dist/ freshness, and hits are EXPECTED until a
	// fresh production build (npm run build) replaces stale pre-hardening output.
	const message = [
		'Lightspeed evasion gate: dist/ carries Lightspeed Helper detector hits.',
		'Violations are EXPECTED until a fresh production build (npm run build):',
		'this gate verifies dist/ freshness against the Lightspeed Helper',
		'1.5.4.1796327826 detector patterns (docs/evasion-handoff-2026-12-09.md §7.1/T11).',
		formatAuditReport(report)
	].join('\n');
	// The dist scan legitimately takes ~90s on a full production tree
	// (thousands of files, multi-MB vendor bundles × detector regexes), far
	// above vitest's default 5s testTimeout — give it an explicit budget.
	expect(report.violations, message).toEqual([]);
	expect(Array.isArray(report.reserved)).toBe(true);
}, 300_000);
