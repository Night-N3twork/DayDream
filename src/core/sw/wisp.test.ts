import { afterEach, expect, it, vi } from 'vitest';
import { WispManager } from './wisp';
import { createWispTestStore as store } from './wisp.test-utils';

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});
it('shares a verified generated endpoint with concurrent callers and later startup', async () => {
	const settings = store();
	const urls: string[] = [];
	let finish!: (ok: boolean) => void;
	const manager = new WispManager(settings, {
		generateCloudflare: () => 'wss://cf.example/wisp/',
		probe: async url => {
			urls.push(url);
			return new Promise(resolve => {
				finish = resolve;
			});
		}
	});
	const a = manager.resolveGenerated();
	const b = manager.resolveGenerated();
	await vi.waitFor(() => expect(urls).toHaveLength(1));
	finish(true);
	expect(await a).toBe('wss://cf.example/wisp/');
	expect(await b).toBe('wss://cf.example/wisp/');
	expect(await manager.resolveGenerated()).toBe('wss://cf.example/wisp/');
	expect(settings.values.get('wisp')).toBe('wss://cf.example/wisp/');
	expect(urls).toHaveLength(1);
});
it('detaches cancellation without cancelling another caller; final detach aborts and fences persistence', async () => {
	const settings = store();
	let probeSignal!: AbortSignal;
	const manager = new WispManager(settings, {
		generateCloudflare: () => 'wss://cf.example/wisp/',
		probe: async (_url, { signal }) => {
			probeSignal = signal;
			return new Promise(() => {});
		}
	});
	const a = new AbortController(),
		b = new AbortController();
	const first = manager
		.resolveGenerated({ signal: a.signal })
		.catch(e => e.name);
	const second = manager
		.resolveGenerated({ signal: b.signal })
		.catch(e => e.name);
	await vi.waitFor(() => expect(probeSignal).toBeDefined());
	a.abort();
	expect(await first).toBe('AbortError');
	expect(probeSignal.aborted).toBe(false);
	b.abort();
	expect(await second).toBe('AbortError');
	expect(probeSignal.aborted).toBe(true);
	expect(settings.values.has('wisp')).toBe(false);
});
it('never persists exhausted candidates and uses one Dino URL', async () => {
	vi.useFakeTimers();
	const settings = store();
	const urls: string[] = [];
	const manager = new WispManager(settings, {
		generateCloudflare: () => 'wss://cf.example/wisp/',
		generateDino: () => 'wss://one.net.dino.icu/wisp/',
		probe: async url => {
			urls.push(url);
			return false;
		}
	});
	const result = manager.resolveGenerated().catch(() => 'failed');
	await vi.advanceTimersByTimeAsync(130000);
	expect(await result).toBe('failed');
	expect(urls.slice(0, 3)).toEqual([
		'wss://cf.example/wisp/',
		'wss://TmlnaHROZXR3b3JrV2lucw.net.dino.icu/wisp/',
		'wss://one.net.dino.icu/wisp/'
	]);
	expect(new Set(urls.slice(2)).size).toBe(1);
	expect(settings.values.has('wisp')).toBe(false);
});
it('keeps saved and host overrides ahead of automatic generation', async () => {
	const settings = store({ wisp: 'wss://saved.example/wisp/' });
	const manager = new WispManager(settings, {
		generateCloudflare: () => {
			throw Error('must not generate');
		}
	});
	expect(await manager.ensureWisp()).toBe(true);
	expect(settings.values.get('wisp')).toBe('wss://saved.example/wisp/');
});
it('worker startup honors Terbium before its separate saved settings', async () => {
	vi.stubGlobal('self', {
		location: new URL('https://app.example/sw.js'),
		__ddxOverrideWisp: 'wss://host.example/custom'
	});
	const settings = store({ wisp: 'wss://saved.example/wisp/' });
	const manager = new WispManager(settings, {
		generateCloudflare: () => {
			throw Error('must not generate');
		}
	});
	expect(await manager.ensureWisp()).toBe(true);
	expect(settings.values.get('wisp')).toBe('wss://host.example/custom');
});
it('keeps a working local route and single-flights worker-only startup', async () => {
	const settings = store();
	const manager = new WispManager(settings, {
		generateCloudflare: () => {
			throw Error('must not generate');
		}
	});
	const local = vi
		.spyOn(manager, 'probeServer')
		.mockResolvedValue({ url: 'ws://localhost/wisp/', encoded: false });
	expect(
		await Promise.all([manager.ensureWisp(), manager.ensureWisp()])
	).toEqual([true, true]);
	expect(local).toHaveBeenCalledTimes(1);
	expect(settings.values.get('wisp')).toBe('ws://localhost/wisp/');
});
it('replays current generation progress to a joining page and reuses success for worker transport', async () => {
	const settings = store();
	let finish!: (ok: boolean) => void;
	const manager = new WispManager(settings, {
		generateCloudflare: () => 'wss://cf.example/wisp/',
		probe: async () =>
			new Promise(resolve => {
				finish = resolve;
			})
	});
	const first = manager.resolveGenerated();
	await vi.waitFor(() => expect(finish).toBeDefined());
	const phases: string[] = [];
	const second = manager.resolveGenerated({
		onProgress: p => phases.push(p.phase)
	});
	expect(phases).toEqual(['cloudflare']);
	finish(true);
	await Promise.all([first, second]);
	expect(await manager.ensureWisp()).toBe(true);
});
it('isolates a broken subscriber and still publishes to other live consumers', async () => {
	const settings = store();
	const manager = new WispManager(settings, {
		generateCloudflare: () => 'wss://cf.example/wisp/',
		probe: async () => true
	});
	const first = manager.resolveGenerated({
		onProgress: () => {
			throw Error('closed port');
		}
	});
	const second = manager.resolveGenerated();
	expect(await second).toBe('wss://cf.example/wisp/');
	expect(await first).toBe('wss://cf.example/wisp/');
});
it('serializes publication so a cancelled slow write cannot overwrite a newer successful run', async () => {
	const settings = store();
	let unblock!: () => void;
	let writing = false;
	let calls = 0;
	settings.hooks.beforeWrite = async (key, value) => {
		if (key === 'wisp' && String(value).includes('old.')) {
			writing = true;
			await new Promise<void>(resolve => {
				unblock = resolve;
			});
		}
	};
	const manager = new WispManager(settings, {
		generateCloudflare: () =>
			`wss://${calls++ ? 'new' : 'old'}.example/wisp/`,
		probe: async () => true
	});
	const abort = new AbortController();
	const first = manager
		.resolveGenerated({ signal: abort.signal })
		.catch(e => e.name);
	await vi.waitFor(() => expect(writing).toBe(true));
	abort.abort();
	expect(await first).toBe('AbortError');
	const second = manager.resolveGenerated({ fresh: true });
	await new Promise(resolve => setTimeout(resolve, 5));
	unblock();
	expect(await second).toBe('wss://new.example/wisp/');
	expect(settings.values.get('wisp')).toBe('wss://new.example/wisp/');
});

it.each(['host', 'saved'] as const)(
	'keeps %s precedence while an automatic generated run is pending',
	async authority => {
		vi.stubGlobal('self', {
			location: new URL('https://app.example/sw.js'),
			...(authority === 'host'
				? { __ddxOverrideWisp: 'wss://host.example/custom' }
				: {})
		});
		const settings = store({ wisp: 'wss://saved.example/custom' });
		let finish!: (reachable: boolean) => void;
		const manager = new WispManager(settings, {
			generateCloudflare: () => 'wss://generated.example/wisp/',
			probe: async () =>
				new Promise(resolve => {
					finish = resolve;
				})
		});
		const generated = manager.resolveGenerated();
		await vi.waitFor(() => expect(finish).toBeDefined());
		let ensured = false;
		const transport = manager.ensureWisp().then(result => {
			ensured = result;
		});
		try {
			await vi.waitFor(() => expect(ensured).toBe(true));
		} finally {
			finish(true);
			await Promise.all([generated, transport]);
		}
		expect(settings.values.get('wisp')).toBe(
			`wss://${authority}.example/custom`
		);
	}
);

it('automatic publication preserves a custom setting installed while its probe was pending', async () => {
	const settings = store();
	let finish!: (reachable: boolean) => void;
	const manager = new WispManager(settings, {
		generateCloudflare: () => 'wss://generated.example/wisp/',
		probe: async () =>
			new Promise(resolve => {
				finish = resolve;
			})
	});
	const result = manager.resolveGenerated();
	await vi.waitFor(() => expect(finish).toBeDefined());
	await settings.setItem('wisp', 'wss://explicit.example/custom');
	finish(true);
	await result;
	expect(settings.values.get('wisp')).toBe('wss://explicit.example/custom');
});

it('last-consumer cancellation rolls back an in-flight save with no successor generation', async () => {
	const settings = store();
	let release!: () => void;
	let writing = false;
	let didWrite!: () => void;
	const written = new Promise<void>(resolve => {
		didWrite = resolve;
	});
	settings.hooks.afterWrite = (key, value) => {
		if (key === 'wisp' && value === 'wss://cancelled.example/wisp/')
			didWrite();
	};
	settings.hooks.beforeWrite = async (key, value) => {
		if (key === 'wisp' && value === 'wss://cancelled.example/wisp/') {
			writing = true;
			await new Promise<void>(resolve => {
				release = resolve;
			});
		}
	};
	const manager = new WispManager(settings, {
		generateCloudflare: () => 'wss://cancelled.example/wisp/',
		probe: async () => true
	});
	const local = vi
		.spyOn(manager, 'probeServer')
		.mockResolvedValue({ url: 'wss://app.example/wisp/', encoded: false });
	const abort = new AbortController();
	const result = manager
		.resolveGenerated({ signal: abort.signal })
		.catch(error => error.name);
	await vi.waitFor(() => expect(writing).toBe(true));
	abort.abort();
	expect(await result).toBe('AbortError');
	release();
	await written; // Reproduce a startup after the stale physical write, not before it lands.
	expect(await settings.getItem('wisp')).toBeNull();
	expect(settings.values.has('wisp')).toBe(false);
	expect(await manager.ensureWisp()).toBe(true);
	expect(local).toHaveBeenCalledTimes(1);
	expect(settings.values.get('wisp')).toBe('wss://app.example/wisp/');
});

it('a host override arriving during publication wins after the generated write drains', async () => {
	const worker = {
		location: new URL('https://app.example/sw.js'),
		__ddxOverrideWisp: ''
	};
	vi.stubGlobal('self', worker);
	const settings = store();
	let release!: () => void;
	let writing = false;
	settings.hooks.beforeWrite = async (key, value) => {
		if (key === 'wisp' && value === 'wss://generated.example/wisp/') {
			writing = true;
			await new Promise<void>(resolve => {
				release = resolve;
			});
		}
	};
	const manager = new WispManager(settings, {
		generateCloudflare: () => 'wss://generated.example/wisp/',
		probe: async () => true
	});
	const generated = manager.resolveGenerated();
	await vi.waitFor(() => expect(writing).toBe(true));
	worker.__ddxOverrideWisp = 'wss://host.example/custom';
	const transport = manager.ensureWisp();
	release();
	await generated;
	expect(await transport).toBe(true);
	expect(await settings.getItem('wisp')).toBe('wss://host.example/custom');
});

it('a pending worker-only ensure rechecks a host override before completing its shared run', async () => {
	const worker = {
		location: new URL('https://app.example/sw.js'),
		__ddxOverrideWisp: ''
	};
	vi.stubGlobal('self', worker);
	const settings = store();
	let finish!: (reachable: boolean) => void;
	const manager = new WispManager(settings, {
		generateCloudflare: () => 'wss://generated.example/wisp/',
		probe: async () =>
			new Promise(resolve => {
				finish = resolve;
			})
	});
	vi.spyOn(manager, 'probeServer').mockResolvedValue(null);
	const first = manager.ensureWisp();
	await vi.waitFor(() => expect(finish).toBeDefined());
	worker.__ddxOverrideWisp = 'wss://host.example/custom';
	const joining = manager.ensureWisp();
	finish(true);
	expect(await Promise.all([first, joining])).toEqual([true, true]);
	expect(await settings.getItem('wisp')).toBe('wss://host.example/custom');
});
