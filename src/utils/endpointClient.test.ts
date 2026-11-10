import { MessageChannel } from 'node:worker_threads';
import { afterEach, expect, it, vi } from 'vitest';
import {
	requestGeneratedEndpoint,
	createEndpointSelection,
	generateServerFromSettings
} from './endpointClient';
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});
it('uses only the transferred port for progress/results and sends cancel on abort', async () => {
	vi.stubGlobal('MessageChannel', MessageChannel);
	let remote: MessagePort | undefined;
	const worker = {
		postMessage(data: unknown, ports: MessagePort[]) {
			expect(data).toEqual({
				type: 'resolve-generated-endpoint',
				fresh: false
			});
			remote = structuredClone(ports[0], { transfer: [ports[0]] });
		}
	};
	const abort = new AbortController();
	const progress: string[] = [];
	const result = requestGeneratedEndpoint(worker, {
		signal: abort.signal,
		onProgress: p => progress.push(p.phase)
	});
	remote!.postMessage({
		type: 'server-connection-status',
		progress: { phase: 'generating', attempt: 3, elapsedMs: 10 }
	});
	await vi.waitFor(() => expect(progress).toEqual(['generating']));
	remote!.postMessage({
		type: 'endpoint-result',
		url: 'wss://chosen.example/wisp/'
	});
	expect(await result).toBe('wss://chosen.example/wisp/');
	remote!.close();
	const pending = requestGeneratedEndpoint(worker, {
		signal: abort.signal
	}).catch(e => e.name);
	const cancelled = new Promise(resolve => {
		remote!.onmessage = e => resolve(e.data.type);
		remote!.start();
	});
	abort.abort();
	expect(await pending).toBe('AbortError');
	expect(await cancelled).toBe('cancel');
	remote!.close();
});
it('rejects malformed endpoint results instead of accepting a page override', async () => {
	vi.stubGlobal('MessageChannel', MessageChannel);
	const worker = {
		postMessage(_data: unknown, ports: MessagePort[]) {
			ports[0].postMessage({
				type: 'endpoint-result',
				url: 'javascript:alert(1)'
			});
			ports[0].close();
		}
	};
	await expect(requestGeneratedEndpoint(worker)).rejects.toThrow();
});
it('Retry makes a fresh fenced request; pagehide cancels and removes status', async () => {
	vi.stubGlobal('MessageChannel', MessageChannel);
	const ports: MessagePort[] = [];
	const requests: unknown[] = [];
	vi.stubGlobal('navigator', {
		serviceWorker: {
			controller: {
				postMessage(data: unknown, transfer: MessagePort[]) {
					requests.push(data);
					ports.push(
						structuredClone(transfer[0], {
							transfer: [transfer[0]]
						})
					);
				}
			}
		}
	});
	const selection = createEndpointSelection(document);
	const result = selection.resolve().catch(e => e.name);
	await vi.waitFor(() => expect(ports).toHaveLength(1));
	ports[0].postMessage({ type: 'endpoint-error', message: 'exhausted' });
	await vi.waitFor(() =>
		expect(document.querySelector('[role=status] button')).not.toBeNull()
	);
	(
		document.querySelector('[role=status] button') as HTMLButtonElement
	).click();
	await vi.waitFor(() => expect(ports).toHaveLength(2));
	expect(requests[1]).toEqual({
		type: 'resolve-generated-endpoint',
		fresh: true
	});
	ports[0].postMessage({
		type: 'endpoint-result',
		url: 'wss://stale.example/wisp/'
	});
	window.dispatchEvent(new Event('pagehide'));
	expect(await result).toBe('AbortError');
	expect(document.querySelector('[role=status]')).toBeNull();
	ports.forEach(port => port.close());
	selection.dispose();
});
it('settings disables duplicate clicks and commits only a verified result', async () => {
	vi.stubGlobal('MessageChannel', MessageChannel);
	let remote!: MessagePort;
	let requests = 0;
	const saved: string[] = [];
	vi.stubGlobal('navigator', {
		serviceWorker: {
			controller: {
				postMessage(_data: unknown, transfer: MessagePort[]) {
					requests++;
					remote = structuredClone(transfer[0], {
						transfer: [transfer[0]]
					});
				}
			}
		}
	});
	const button = document.createElement('button');
	document.body.appendChild(button);
	const commit = async (url: string) => {
		saved.push(url);
	};
	const pending = generateServerFromSettings(button, commit);
	await generateServerFromSettings(button, commit);
	await vi.waitFor(() => expect(requests).toBe(1));
	expect(button.disabled).toBe(true);
	expect(saved).toEqual([]);
	remote.postMessage({
		type: 'endpoint-result',
		url: 'wss://verified.example/wisp/'
	});
	await pending;
	expect(saved).toEqual(['wss://verified.example/wisp/']);
	expect(button.disabled).toBe(false);
	remote.close();
	button.remove();
});
it('bounds an unresponsive old worker without truncating the resolver budget and releases timers', async () => {
	vi.useFakeTimers();
	vi.stubGlobal('MessageChannel', MessageChannel);
	let remote!: MessagePort;
	const result = requestGeneratedEndpoint({
		postMessage(_data: unknown, transfer: MessagePort[]) {
			remote = structuredClone(transfer[0], { transfer: [transfer[0]] });
		}
	}).catch(e => e.message);
	let settled = false;
	void result.then(() => {
		settled = true;
	});
	await vi.advanceTimersByTimeAsync(130000);
	expect(settled).toBe(false);
	await vi.advanceTimersByTimeAsync(10000);
	expect(await result).toContain('timed out');
	expect(vi.getTimerCount()).toBe(0);
	remote.close();
});
it('changing settings detaches generation and fences a late result without saving', async () => {
	vi.stubGlobal('MessageChannel', MessageChannel);
	let remote!: MessagePort;
	const saved: string[] = [];
	const abort = new AbortController();
	vi.stubGlobal('navigator', {
		serviceWorker: {
			controller: {
				postMessage(_data: unknown, transfer: MessagePort[]) {
					remote = structuredClone(transfer[0], {
						transfer: [transfer[0]]
					});
				}
			}
		}
	});
	const button = document.createElement('button');
	document.body.appendChild(button);
	const pending = generateServerFromSettings(
		button,
		async url => {
			saved.push(url);
		},
		abort.signal
	);
	await vi.waitFor(() => expect(remote).toBeDefined());
	abort.abort();
	remote.postMessage({
		type: 'endpoint-result',
		url: 'wss://late.example/wisp/'
	});
	await pending;
	expect(saved).toEqual([]);
	expect(button.disabled).toBe(false);
	expect(document.querySelector('[role=status]')).toBeNull();
	remote.close();
	button.remove();
});

it('leaving a shadow-root settings section cancels its caller without saving', async () => {
	vi.stubGlobal('MessageChannel', MessageChannel);
	let remote!: MessagePort;
	vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage(_data: unknown, transfer: MessagePort[]) {
		remote = structuredClone(transfer[0], { transfer: [transfer[0]] });
	} } } });
	const host = document.createElement('div'); document.body.appendChild(host);
	const root = host.attachShadow({ mode: 'closed' });
	const button = document.createElement('button'); root.appendChild(button);
	const saved: string[] = [];
	const pending = generateServerFromSettings(button, async url => { saved.push(url); });
	await vi.waitFor(() => expect(remote).toBeDefined());
	button.remove(); await pending;
	expect(saved).toEqual([]); expect(document.querySelector('[role=status]')).toBeNull();
	remote.close(); host.remove();
});
