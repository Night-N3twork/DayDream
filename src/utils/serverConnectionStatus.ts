import type { EndpointProgress } from '@core/shared/endpoint-fallback';

export function createServerConnectionStatus(
	doc: Document,
	retry?: () => void
) {
	// Do not use querySelector: criticalRender scopes it to the app shadow root.
	const mount =
		doc.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', 'body')[0] ??
		doc.documentElement;
	let disposed = false;
	let region: HTMLElement | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let retryButton: HTMLButtonElement | undefined;
	const clear = () => {
		clearInterval(timer);
		timer = undefined;
		retryButton?.removeEventListener('click', onRetry);
		retryButton = undefined;
	};
	const onRetry = () => {
		update({ phase: 'cloudflare', attempt: 0, elapsedMs: 0 });
		retry?.();
	};
	function update(progress: EndpointProgress) {
		if (disposed) return;
		clear();
		if (progress.phase === 'connected' || progress.phase === 'cancelled') {
			region?.remove();
			region = undefined;
			return;
		}
		if (!region) {
			region = doc.createElementNS(
				'http://www.w3.org/1999/xhtml',
				'div'
			) as HTMLElement;
			region.setAttribute('role', 'status');
			region.setAttribute('aria-live', 'polite');
			region.style.cssText =
				'position:fixed;bottom:16px;left:16px;z-index:2147483647;padding:12px;background:#18181b;color:white;border-radius:8px;font:14px sans-serif;max-width:90vw';
			mount.appendChild(region);
		}
		if (progress.phase === 'failed') {
			region.textContent = 'Could not connect to a server. ';
			retryButton = doc.createElementNS(
				'http://www.w3.org/1999/xhtml',
				'button'
			) as HTMLButtonElement;
			retryButton.textContent = 'Retry';
			retryButton.addEventListener('click', onRetry);
			region.appendChild(retryButton);
		} else if (progress.phase === 'generating') {
			const started = performance.now();
			const render = () => {
				if (region)
					region.textContent = `Generating server and waiting for connection… ${Math.floor(Math.min(progress.budgetMs ?? 120000, progress.elapsedMs + performance.now() - started) / 1000)}s / ${Math.floor((progress.budgetMs ?? 120000) / 1000)}s`;
			};
			render();
			timer = setInterval(render, 1000);
		} else region.textContent = 'Connecting to server…';
	}
	return {
		update,
		dispose() {
			disposed = true;
			clear();
			region?.remove();
			region = undefined;
		}
	};
}
