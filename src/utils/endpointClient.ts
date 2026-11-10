import type { EndpointProgress } from '@core/shared/endpoint-fallback';
import { createServerConnectionStatus } from './serverConnectionStatus';

type WorkerTarget = {
	postMessage(message: unknown, transfer: Transferable[]): void;
};
export function requestGeneratedEndpoint(
	worker: WorkerTarget,
	options: {
		signal?: AbortSignal;
		fresh?: boolean;
		onProgress?: (value: EndpointProgress) => void;
	} = {}
): Promise<string> {
	return new Promise((resolve, reject) => {
		const channel = new MessageChannel();
		const { signal } = options;
		let settled = false;
		const timer = setTimeout(() => {
			channel.port1.postMessage({ type: 'cancel' });
			finish(new Error('Endpoint request timed out'));
		}, 140000); // Above the full 5s + 5s + 120s policy budget, not a per-download timeout.
		const finish = (error?: unknown, url?: string) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener('abort', cancel);
			channel.port1.onmessage = null;
			channel.port1.onmessageerror = null;
			channel.port1.close();
			channel.port2.close();
			if (error) reject(error);
			else resolve(url!);
		};
		const cancel = () => {
			channel.port1.postMessage({ type: 'cancel' });
			finish(new DOMException('Cancelled', 'AbortError'));
		};
		channel.port1.onmessage = event => {
			if (settled || signal?.aborted) return;
			const data = event.data;
			if (
				data?.type === 'server-connection-status' &&
				isProgress(data.progress)
			)
				options.onProgress?.(data.progress);
			if (data?.type === 'endpoint-error')
				finish(
					new Error(
						typeof data.message === 'string'
							? data.message
							: 'Endpoint resolution failed'
					)
				);
			if (data?.type === 'endpoint-result') {
				try {
					const url = new URL(data.url);
					if (
						url.protocol !== 'wss:' ||
						url.pathname !== '/wisp/' ||
						url.username ||
						url.password
					)
						throw Error('Invalid endpoint result');
					finish(undefined, data.url);
				} catch {
					finish(new Error('Invalid endpoint result'));
				}
			}
		};
		channel.port1.onmessageerror = () =>
			finish(new Error('Endpoint channel failed'));
		channel.port1.start();
		if (signal?.aborted) {
			cancel();
			return;
		}
		signal?.addEventListener('abort', cancel, { once: true });
		try {
			worker.postMessage(
				{
					type: 'resolve-generated-endpoint',
					fresh: options.fresh === true
				},
				[channel.port2]
			);
		} catch (error) {
			finish(error);
		}
	});
}

function isProgress(value: unknown): value is EndpointProgress {
	const p = value as EndpointProgress | undefined;
	return (
		!!p &&
		[
			'cloudflare',
			'fixed-fallback',
			'generating',
			'connected',
			'failed',
			'cancelled'
		].includes(p.phase) &&
		Number.isFinite(p.attempt) &&
		Number.isFinite(p.elapsedMs)
	);
}

/** Wait for claim(), without starting any page-side network probes. */
async function controlledWorker(signal: AbortSignal): Promise<ServiceWorker> {
	const service = navigator.serviceWorker;
	if (service.controller) return service.controller;
	return new Promise((resolve, reject) => {
		const cleanup = () => {
			clearTimeout(timer);
			service.removeEventListener('controllerchange', changed);
			signal.removeEventListener('abort', abort);
		};
		const changed = () => {
			if (service.controller) {
				cleanup();
				resolve(service.controller);
			}
		};
		const abort = () => {
			cleanup();
			reject(new DOMException('Cancelled', 'AbortError'));
		};
		const timer = setTimeout(() => {
			cleanup();
			reject(new Error('No controlling service worker'));
		}, 10000);
		service.addEventListener('controllerchange', changed);
		signal.addEventListener('abort', abort, { once: true });
		if (signal.aborted) abort();
		else changed();
	});
}

/** A page-owned status/retry lifecycle. A retry starts a fresh port and fences the old run. */
export function createEndpointSelection(doc: Document) {
	const controller = new AbortController();
	let pending: Promise<string> | undefined;
	let resume: (() => void) | undefined;
	const status = createServerConnectionStatus(doc, () => {
		const next = resume;
		resume = undefined;
		next?.();
	});
	const dispose = () => {
		controller.abort();
		status.dispose();
		doc.defaultView?.removeEventListener('pagehide', dispose);
	};
	doc.defaultView?.addEventListener('pagehide', dispose, { once: true });
	return {
		resolve(fresh = false): Promise<string> {
			if (pending) return pending;
			pending = (async () => {
				while (!controller.signal.aborted) {
					status.update({
						phase: 'cloudflare',
						attempt: 0,
						elapsedMs: 0
					});
					try {
						const worker = await controlledWorker(
							controller.signal
						);
						const url = await requestGeneratedEndpoint(worker, {
							signal: controller.signal,
							fresh,
							onProgress: status.update
						});
						status.update({
							phase: 'connected',
							attempt: 0,
							elapsedMs: 0
						});
						return url;
					} catch (error) {
						if (controller.signal.aborted) throw error;
						status.update({
							phase: 'failed',
							attempt: 0,
							elapsedMs: 0
						});
						await new Promise<void>((resolve, reject) => {
							const abort = () => {
								resume = undefined;
								reject(
									new DOMException('Cancelled', 'AbortError')
								);
							};
							controller.signal.addEventListener('abort', abort, {
								once: true
							});
							resume = () => {
								controller.signal.removeEventListener(
									'abort',
									abort
								);
								resolve();
							};
						});
						fresh = true;
					}
				}
				throw new DOMException('Cancelled', 'AbortError');
			})().finally(() => {
				pending = undefined;
			});
			return pending;
		},
		signal: controller.signal,
		dispose
	};
}

export async function generateServerFromSettings(
	button: HTMLButtonElement,
	commit: (url: string) => Promise<void>,
	signal?: AbortSignal
): Promise<void> {
	if (button.disabled) return;
	button.disabled = true;
	const selection = createEndpointSelection(button.ownerDocument);
	const cancel = () => selection.dispose();
	signal?.addEventListener('abort', cancel, { once: true });
	if (signal?.aborted) cancel();
	const observer = new MutationObserver(() => {
		if (!button.isConnected) selection.dispose();
	});
	observer.observe(button.ownerDocument, { childList: true, subtree: true });
	if (button.getRootNode() !== button.ownerDocument)
		observer.observe(button.getRootNode(), {
			childList: true,
			subtree: true
		});
	try {
		const url = await selection.resolve(true);
		if (button.isConnected && !signal?.aborted) await commit(url);
	} catch (error) {
		if (!(error instanceof DOMException && error.name === 'AbortError'))
			console.warn('[settings] Server generation failed:', error);
	} finally {
		signal?.removeEventListener('abort', cancel);
		observer.disconnect();
		selection.dispose();
		button.disabled = false;
	}
}
