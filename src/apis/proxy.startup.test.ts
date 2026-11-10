import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Proxy } from './proxy';

const state = vi.hoisted(() => ({
	values: new Map<string, unknown>(),
	built: [] as unknown[]
}));
vi.mock('@apis/settings', () => ({
	SettingsAPI: class {
		async getItem(key: string) {
			return state.values.get(key) ?? null;
		}
		async setItem(key: string, value: unknown) {
			state.values.set(key, value);
			return value;
		}
	}
}));
vi.mock('@apis/logging', () => ({ Logger: class {} }));
vi.mock('@core/shared/transport', () => ({
	resolveTransportConfig: async (settings: any, fallback: () => string) => ({
		kind: 'libcurl',
		wisp: (await settings.getItem('wisp')) || fallback()
	}),
	buildTransport: async (config: unknown) => {
		state.built.push(config);
		return { kind: 'libcurl', instance: {} };
	}
}));

class Socket extends EventTarget {
	static urls: string[] = [];
	static instances: Socket[] = [];
	static reachable = new Set<string>();
	static hang = false;
	closed = false;
	constructor(url: string) {
		super();
		Socket.urls.push(url);
		Socket.instances.push(this);
		if (!Socket.hang)
			queueMicrotask(() =>
				this.dispatchEvent(
					new Event(Socket.reachable.has(url) ? 'open' : 'error')
				)
			);
	}
	close() {
		this.closed = true;
	}
}
class ControllerBoundary {
	constructor() {
		throw Error('controller boundary');
	}
}
function selection(result = 'wss://chosen.example/wisp/') {
	const abort = new AbortController();
	return {
		signal: abort.signal,
		dispose: () => abort.abort(),
		resolve: vi.fn(async () => result)
	};
}
function start(chosen = selection()) {
	const proxy = new Proxy(
		ControllerBoundary,
		{ active: {} },
		{} as SJConfig,
		{} as SJFlags,
		chosen
	);
	return { proxy, chosen };
}
beforeEach(() => {
	state.values.clear();
	state.built = [];
	Socket.urls = [];
	Socket.instances = [];
	Socket.reachable.clear();
	Socket.hang = false;
	vi.stubGlobal('WebSocket', Socket);
	vi.stubGlobal('navigator', { serviceWorker: { controller: {} } });
});
afterEach(() => {
	delete window.__ddxOverrideWisp;
	vi.unstubAllGlobals();
	vi.useRealTimers();
});
it('honors the host override without any reachability or automatic generation probes', async () => {
	window.__ddxOverrideWisp = 'wss://host.example/custom';
	state.values.set('wisp', 'wss://saved.example/wisp/');
	const { proxy, chosen } = start();
	await expect(proxy.initReady).rejects.toThrow('controller boundary');
	expect(Socket.urls).toEqual([]);
	expect(chosen.resolve).not.toHaveBeenCalled();
	expect(proxy.wispUrl).toBe('wss://host.example/custom');
	expect(state.values.get('wisp')).toBe(proxy.wispUrl);
});
it('keeps reachable saved endpoints ahead of local and automatic selection', async () => {
	const url = 'wss://saved.example/custom';
	state.values.set('wisp', url);
	Socket.reachable.add(url);
	const { proxy, chosen } = start();
	await expect(proxy.initReady).rejects.toThrow('controller boundary');
	expect(Socket.urls).toEqual([url]);
	expect(chosen.resolve).not.toHaveBeenCalled();
	expect(proxy.wispUrl).toBe(url);
});
it('keeps a working local route without asking the broker to generate', async () => {
	const url = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/wisp/`;
	Socket.reachable.add(url);
	const { proxy, chosen } = start();
	await expect(proxy.initReady).rejects.toThrow('controller boundary');
	expect(Socket.urls).toEqual([url]);
	expect(chosen.resolve).not.toHaveBeenCalled();
	expect(state.values.get('wisp')).toBe(url);
});
it('persists only the verified result returned by the worker-owned selection', async () => {
	const { proxy, chosen } = start();
	await expect(proxy.initReady).rejects.toThrow('controller boundary');
	expect(chosen.resolve).toHaveBeenCalledTimes(1);
	expect(proxy.wispUrl).toBe('wss://chosen.example/wisp/');
	expect(state.values.get('wisp')).toBe(proxy.wispUrl);
});
it('does not persist a fallback or failed candidate when selection rejects', async () => {
	const chosen = selection();
	chosen.resolve.mockRejectedValue(Error('exhausted'));
	const { proxy } = start(chosen);
	await expect(proxy.initReady).rejects.toThrow('exhausted');
	expect(state.values.has('wisp')).toBe(false);
	expect(state.built).toEqual([]);
});
it('page disposal closes a pending local socket and prevents generation/persistence', async () => {
	vi.useFakeTimers();
	Socket.hang = true;
	const { proxy, chosen } = start();
	const result = proxy.initReady.catch(e => e.name);
	await vi.advanceTimersByTimeAsync(0);
	expect(Socket.instances).toHaveLength(1);
	chosen.dispose();
	expect(Socket.instances[0].closed).toBe(true);
	expect(await result).toBe('AbortError');
	expect(chosen.resolve).not.toHaveBeenCalled();
	expect(state.values.has('wisp')).toBe(false);
	expect(vi.getTimerCount()).toBe(0);
});
