import { expect, it, vi, afterEach } from 'vitest';
import { MessageChannel } from 'node:worker_threads';
import { isOwnedEndpointClient, handleEndpointRequest } from './endpointBridge';
import { WispManager } from './wisp';
import { createWispTestStore } from './wisp.test-utils';
afterEach(() => vi.useRealTimers());

const scope = 'https://app.example/work/';
const client = {
	id: 'owned',
	type: 'window',
	url: 'https://app.example/work/app/index.svg',
	frameType: 'top-level'
};
it('requires an actual controlled window client matching the event source and app route', async () => {
	const clients = { get: async () => client, matchAll: async () => [client] };
	expect(await isOwnedEndpointClient({ ...client }, clients, scope)).toBe(
		true
	);
	expect(
		await isOwnedEndpointClient({ ...client, id: 'spoof' }, clients, scope)
	).toBe(false);
	expect(
		await isOwnedEndpointClient(
			client,
			{ ...clients, matchAll: async () => [] },
			scope
		)
	).toBe(false);
	for (const url of [
		'https://evil.example/work/',
		'https://app.example/other/',
		'https://app.example/work/assets/arbitrary.html',
		'https://app.example/work/internal/newtab/'
	]) {
		const other = { ...client, url };
		expect(
			await isOwnedEndpointClient(
				other,
				{ get: async () => other, matchAll: async () => [other] },
				scope
			)
		).toBe(false);
	}
});
it('delivers progress and verified results only on the owned request port', async () => {
	const settings = createWispTestStore();
	const { values } = settings;
	const manager = new WispManager(settings, {
		generateCloudflare: () => 'wss://verified.example/wisp/',
		probe: async () => true
	});
	const channel = new MessageChannel();
	const messages: any[] = [];
	channel.port1.on('message', data => messages.push(data));
	const data = {
		type: 'resolve-generated-endpoint',
		url: 'wss://unprobed.example/wisp/'
	};
	await handleEndpointRequest(
		{
			data,
			source: client,
			ports: [channel.port2 as unknown as MessagePort]
		},
		{ get: async () => client, matchAll: async () => [client] },
		scope,
		manager
	);
	await vi.waitFor(() =>
		expect(messages.some(m => m.type === 'endpoint-result')).toBe(true)
	);
	expect(messages.find(m => m.type === 'endpoint-result').url).toBe(
		'wss://verified.example/wisp/'
	);
	expect(messages.some(m => m.type === 'server-connection-status')).toBe(
		true
	);
	expect(values.get('wisp')).toBe('wss://verified.example/wisp/');
	channel.port1.close();
});
it('port cancellation detaches only its client while a concurrent page still receives the shared result', async () => {
	let finish!: (reachable: boolean) => void;
	let probes = 0;
	const settings = createWispTestStore();
	const { values } = settings;
	const manager = new WispManager(settings, {
		generateCloudflare: () => 'wss://shared.example/wisp/',
		probe: async () => {
			probes++;
			return new Promise(resolve => {
				finish = resolve;
			});
		}
	});
	const first = new MessageChannel(),
		second = new MessageChannel();
	const clients = { get: async () => client, matchAll: async () => [client] };
	const firstMessages: any[] = [],
		secondMessages: any[] = [];
	first.port1.on('message', data => firstMessages.push(data));
	second.port1.on('message', data => secondMessages.push(data));
	const a = handleEndpointRequest(
		{
			data: { type: 'resolve-generated-endpoint' },
			source: client,
			ports: [first.port2 as unknown as MessagePort]
		},
		clients,
		scope,
		manager
	);
	const b = handleEndpointRequest(
		{
			data: { type: 'resolve-generated-endpoint', fresh: true },
			source: client,
			ports: [second.port2 as unknown as MessagePort]
		},
		clients,
		scope,
		manager
	);
	await vi.waitFor(() =>
		expect(
			firstMessages.some(m => m.type === 'server-connection-status')
		).toBe(true)
	);
	first.port1.postMessage({ type: 'cancel' });
	await a;
	finish(true);
	await b;
	await vi.waitFor(() =>
		expect(secondMessages.some(m => m.type === 'endpoint-result')).toBe(
			true
		)
	);
	expect(firstMessages.some(m => m.type === 'endpoint-result')).toBe(false);
	expect(probes).toBe(1);
	expect(values.get('wisp')).toBe('wss://shared.example/wisp/');
	first.port1.close();
	second.port1.close();
});
it('detaches a disappeared window so orphaned page work cannot keep generating', async () => {
	vi.useFakeTimers();
	let present = true;
	let probeSignal: AbortSignal | undefined;
	const settings = createWispTestStore();
	const { values } = settings;
	const manager = new WispManager(settings, {
		generateCloudflare: () => 'wss://pending.example/wisp/',
		probe: async (_url, { signal }) => {
			probeSignal = signal;
			return new Promise(() => {});
		}
	});
	const channel = new MessageChannel();
	const work = handleEndpointRequest(
		{
			data: { type: 'resolve-generated-endpoint' },
			source: client,
			ports: [channel.port2 as unknown as MessagePort]
		},
		{
			get: async () => (present ? client : undefined),
			matchAll: async () => (present ? [client] : [])
		},
		scope,
		manager
	);
	await vi.advanceTimersByTimeAsync(0);
	expect(probeSignal).toBeDefined();
	present = false;
	await vi.advanceTimersByTimeAsync(1100);
	expect(probeSignal?.aborted).toBe(true);
	await work;
	expect(values.size).toBe(0);
	expect(vi.getTimerCount()).toBe(0);
	channel.port1.close();
});

it('rejects an unowned request on its port without starting or persisting any endpoint', async () => {
	let generated = 0;
	const settings = createWispTestStore();
	settings.hooks.beforeWrite = async (_key, value) => {
		throw Error(`unexpected write ${value}`);
	};
	const manager = new WispManager(settings, {
		generateCloudflare: () => {
			generated++;
			return 'wss://never.example/wisp/';
		},
		probe: async () => true
	});
	const channel = new MessageChannel();
	const received = new Promise<any>(resolve =>
		channel.port1.once('message', resolve)
	);
	await handleEndpointRequest(
		{
			data: { type: 'resolve-generated-endpoint' },
			source: client,
			ports: [channel.port2 as unknown as MessagePort]
		},
		{ get: async () => client, matchAll: async () => [] },
		scope,
		manager
	);
	expect((await received).type).toBe('endpoint-error');
	expect(generated).toBe(0);
	channel.port1.close();
});
