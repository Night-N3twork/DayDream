import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const settings = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@core/sw/settings', () => ({
	ServiceWorkerSettings: class {
		async getItem(key: string) {
			return settings.get(key) ?? null;
		}
		async setItem(key: string, value: unknown) {
			settings.set(key, value);
			return value;
		}
	}
}));
vi.mock('@core/sw/console', () => ({ installConsolePolyfill() {} }));
vi.mock('@core/sw/cache', () => ({
	primeJsonCache: async () => {},
	serveInternalPage: async () => new Response('internal'),
	serveJsonFile: async () => new Response('json'),
	serveResFile: async () => new Response('resource')
}));
vi.mock('@core/helium/host/webRequest/sw-hook', () => ({
	applySwDnrUpdate() {},
	evaluateSwLevelRules: async () => null,
	SW_DNR_UPDATE_MESSAGE_TYPE: 'dnr'
}));
vi.mock('@core/shared/transport', () => ({
	resolveTransportConfig: async (store: any, fallback: () => string) => ({
		kind: (await store.getItem('transports')) || 'libcurl',
		wisp: (await store.getItem('wisp')) || fallback()
	}),
	buildTransport: async (cfg: unknown) => ({
		signature: JSON.stringify(cfg),
		instance: {}
	}),
	transportFetch: async () => new Response('proxied')
}));

let handlers: Map<string, (event: any) => void>;
let sockets: string[];
beforeEach(async () => {
	vi.resetModules();
	settings.clear();
	handlers = new Map();
	sockets = [];
	vi.stubGlobal('self', {
		location: new URL('https://app.example/worker.js'),
		clients: { claim: async () => {} },
		skipWaiting() {},
		addEventListener: (type: string, callback: (event: any) => void) =>
			handlers.set(type, callback)
	});
	vi.stubGlobal('importScripts', () => {});
	vi.stubGlobal('caches', {});
	vi.stubGlobal('$scramjetController', { shouldRoute: () => false });
	vi.stubGlobal('fetch', async () => new Response('native'));
	vi.stubGlobal(
		'WebSocket',
		class extends EventTarget {
			constructor(url: string) {
				super();
				sockets.push(url);
				queueMicrotask(() => this.dispatchEvent(new Event('error')));
			}
			close() {}
		}
	);
	await import('./index');
});
afterEach(() => vi.unstubAllGlobals());
async function request(path: string) {
	let response!: Promise<Response>;
	handlers.get('fetch')!({
		request: new Request('https://app.example' + path),
		respondWith(value: Promise<Response>) {
			response = value;
		}
	});
	return response;
}
it('activation and ordinary app/internal/cache assets do not start endpoint sockets', async () => {
	let activated!: Promise<unknown>;
	handlers.get('activate')!({
		waitUntil(value: Promise<unknown>) {
			activated = value;
		}
	});
	await activated;
	for (const path of [
		'/app/index.html',
		'/internal/settings/',
		'/assets/main.js',
		'/resources/file.css'
	]) {
		expect((await request(path)).status).toBe(200);
	}
	expect(sockets).toEqual([]);
});
it('actual worker transport use retains a saved endpoint without automatic generation', async () => {
	settings.set('wisp', 'wss://saved.example/custom');
	expect(await (await request('/api/store/catalog')).text()).toBe('proxied');
	expect(sockets).toEqual([]);
});
it('Pulsar worker transport does not trigger Wisp generation', async () => {
	settings.set('transports', 'pulsar');
	expect(await (await request('/api/store/catalog')).text()).toBe('proxied');
	expect(sockets).toEqual([]);
});
