import { afterEach, expect, it, vi } from 'vitest';
import { autogenerateWispUrl } from './proxy';
afterEach(() => vi.useRealTimers());
it('normalizes one Cloudflare candidate to secure /wisp/ then checks fixed fallback', async () => {
	const urls: string[] = [];
	let generated = 0;
	const result = await autogenerateWispUrl({
		genBaseServerURL: () => {
			generated++;
			return 'ws://cf.example/';
		},
		secure: false,
		wsPing: async url => {
			urls.push(url);
			return { online: urls.length === 2, ping: 0 };
		}
	});
	expect(result).toBe('wss://TmlnaHROZXR3b3JrV2lucw.net.dino.icu/wisp/');
	expect(urls).toEqual([
		'wss://cf.example/wisp/',
		'wss://TmlnaHROZXR3b3JrV2lucw.net.dino.icu/wisp/'
	]);
	expect(generated).toBe(1);
});
it('returns null on exhaustion without generating more Cloudflare candidates', async () => {
	vi.useFakeTimers();
	let count = 0;
	const urls: string[] = [];
	const result = autogenerateWispUrl({
		genBaseServerURL: () => {
			count++;
			return 'cf.example/wisp/';
		},
		secure: true,
		generateDino: () => 'wss://one.net.dino.icu/wisp/',
		wsPing: async url => {
			urls.push(url);
			return { online: false, ping: 0 };
		}
	});
	await vi.advanceTimersByTimeAsync(130000);
	expect(await result).toBeNull();
	expect(count).toBe(1);
	expect(new Set(urls.slice(2))).toEqual(
		new Set(['wss://one.net.dino.icu/wisp/'])
	);
});
