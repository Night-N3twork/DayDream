import { describe, expect, it, vi } from 'vitest';
import { ServiceWorkerSettings } from './settings';
import type { StorageRequestExecutor } from './settings';
import { createWispTestStore } from './wisp.test-utils';

describe('ServiceWorkerSettings', () => {
	it('delegates settings operations to its local serialized executor', async () => {
		const executor: StorageRequestExecutor = {
			execute: vi
				.fn()
				.mockResolvedValueOnce('dark')
				.mockResolvedValueOnce('light')
		};
		const settings = new ServiceWorkerSettings(executor);

		await expect(settings.getItem('theme')).resolves.toBe('dark');
		await expect(settings.setItem('theme', 'light')).resolves.toBe('light');

		expect(executor.execute).toHaveBeenNthCalledWith(1, {
			id: 1,
			operation: 'getItem',
			filePath: '/settings.json',
			folderPath: '/',
			key: 'theme'
		});
		expect(executor.execute).toHaveBeenNthCalledWith(2, {
			id: 2,
			operation: 'setItem',
			filePath: '/settings.json',
			folderPath: '/',
			key: 'theme',
			value: 'light'
		});
	});
});

it.each(['wisp', 'wisp:encoded'])(
	'rolls back cancellation during %s before queued explicit settings can run',
	async heldKey => {
		const settings = createWispTestStore({
			wisp: 'wss://previous.example/custom',
			'wisp:encoded': true
		});
		const abort = new AbortController();
		let release!: () => void;
		let started!: () => void;
		const writing = new Promise<void>(resolve => {
			started = resolve;
		});
		settings.hooks.beforeWrite = async key => {
			if (key === heldKey) {
				// Hold only the candidate write, not rollback or the queued explicit write.
				settings.hooks.beforeWrite = undefined;
				started();
				await new Promise<void>(resolve => {
					release = resolve;
				});
			}
		};
		const result = settings.commitGeneratedWisp(
			'wss://cancelled.example/wisp/',
			{
				expected: 'wss://previous.example/custom',
				signal: abort.signal,
				isCurrent: () => true
			}
		);
		await writing;
		abort.abort();
		const observed = settings.getItem('wisp');
		const explicit = settings.setItem(
			'wisp',
			'wss://explicit.example/custom'
		);
		release();
		expect(await result).toBe(false);
		expect(await observed).toBe('wss://previous.example/custom');
		await explicit;
		expect(await settings.getItem('wisp')).toBe(
			'wss://explicit.example/custom'
		);
		expect(await settings.getItem('wisp:encoded')).toBe(true);
	}
);

it('conditional generated publication cannot replace an explicit setting queued before its transaction', async () => {
	const settings = createWispTestStore();
	const explicit = settings.setItem('wisp', 'wss://explicit.example/custom');
	const result = settings.commitGeneratedWisp(
		'wss://generated.example/wisp/',
		{
			expected: null,
			signal: new AbortController().signal,
			isCurrent: () => true
		}
	);
	await explicit;
	expect(await result).toBe(false);
	expect(await settings.getItem('wisp')).toBe(
		'wss://explicit.example/custom'
	);
});
