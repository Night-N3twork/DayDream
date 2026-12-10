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
	// as a violation inside auditDistTree; here we assert the full scrub.
	expect(report.violations, formatAuditReport(report)).toEqual([]);
	expect(Array.isArray(report.reserved)).toBe(true);
});
