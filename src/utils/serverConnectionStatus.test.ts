import { afterEach, expect, it, vi } from 'vitest';
import { createServerConnectionStatus } from './serverConnectionStatus';
afterEach(() => {
	document.body.innerHTML = '';
	vi.useRealTimers();
});
it('shows an accessible elapsed status then cleans up on success and ignores disposed updates', () => {
	vi.useFakeTimers();
	const status = createServerConnectionStatus(document);
	status.update({
		phase: 'generating',
		attempt: 3,
		elapsedMs: 18000,
		budgetMs: 120000
	});
	expect(
		document.querySelector('[role=status]')?.getAttribute('aria-live')
	).toBe('polite');
	expect(document.body.textContent).toContain('18s / 120s');
	vi.advanceTimersByTime(1000);
	expect(document.body.textContent).toContain('19s / 120s');
	status.update({ phase: 'connected', attempt: 3, elapsedMs: 19000 });
	expect(document.querySelector('[role=status]')).toBeNull();
	status.dispose();
	status.update({ phase: 'failed', attempt: 1, elapsedMs: 0 });
	expect(document.querySelector('[role=status]')).toBeNull();
	expect(vi.getTimerCount()).toBe(0);
});
it('failure offers Retry, which resets the surface and invokes its owner once', () => {
	const retry = vi.fn();
	const status = createServerConnectionStatus(document, retry);
	status.update({ phase: 'failed', attempt: 4, elapsedMs: 120000 });
	const button = document.querySelector('button')!;
	button.click();
	button.click();
	expect(retry).toHaveBeenCalledTimes(1);
	expect(document.body.textContent).toContain('Connecting');
	status.dispose();
});
it('mounts inside the outer XHTML body of an SVG even with shadow-scoped document queries', () => {
	const doc = new DOMParser().parseFromString(
		'<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><div id="app-host"/></body></foreignObject></svg>',
		'image/svg+xml'
	);
	const body = doc.getElementsByTagNameNS(
		'http://www.w3.org/1999/xhtml',
		'body'
	)[0];
	const host = doc.getElementById('app-host')!;
	host.attachShadow({ mode: 'open' });
	doc.querySelector = () => null;
	const status = createServerConnectionStatus(doc);
	status.update({ phase: 'cloudflare', attempt: 1, elapsedMs: 0 });
	expect(body.textContent).toContain('Connecting');
	expect(body.querySelector('[role=status]')?.namespaceURI).toBe(
		'http://www.w3.org/1999/xhtml'
	);
	status.dispose();
});
