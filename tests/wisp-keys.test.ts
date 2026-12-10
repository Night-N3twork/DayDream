import { describe, expect, it } from 'vitest';
import {
	WISP_CHANGED_EVENT,
	WISP_ENCODED_KEY,
	WISP_KEY,
	legacyWispKeyNames,
	migrateWispKeys
} from '../src/core/shared/wisp-keys';

function fakeStorage(initial: Record<string, any>) {
	const store = new Map(Object.entries(initial));
	return {
		store,
		storage: {
			getItem: (k: string) =>
				Promise.resolve(store.has(k) ? store.get(k) : null),
			setItem: (k: string, v: any) => (store.set(k, v), Promise.resolve()),
			removeItem: (k: string) => (store.delete(k), Promise.resolve())
		}
	};
}

// Before the build transform renames the constants, WISP_KEY and
// WISP_ENCODED_KEY are the same strings as the legacy names, so a single
// key/value map cannot represent the state the migration exists for
// (legacy keys populated, renamed keys absent). This fake stands in for
// the renamed build output: it splits the two namespaces and follows the
// migration's documented access order — probe the new key, read the
// legacy keys, write the new keys, remove the legacy keys.
function renamedBuildStorage(
	legacyInitial: Record<string, any>,
	newInitial: Record<string, any> = {}
) {
	const legacyStore = new Map(Object.entries(legacyInitial));
	const newStore = new Map(Object.entries(newInitial));
	let reads = 0;
	return {
		legacyStore,
		newStore,
		storage: {
			getItem: (k: string) => {
				reads += 1;
				// First read: the new-key probe against the renamed build.
				const source = reads === 1 ? newStore : legacyStore;
				return Promise.resolve(
					source.has(k) ? source.get(k) : null
				);
			},
			// The migration only ever writes the current keys.
			setItem: (k: string, v: any) => (
				newStore.set(k, v),
				Promise.resolve()
			),
			// The migration only ever removes the legacy keys.
			removeItem: (k: string) => (
				legacyStore.delete(k),
				Promise.resolve()
			)
		}
	};
}

describe('wisp key migration', () => {
	it('exports the legacy-compatible key constants', () => {
		expect(WISP_KEY).toBe('wisp');
		expect(WISP_ENCODED_KEY).toBe('wisp:encoded');
		expect(WISP_CHANGED_EVENT).toBe('wisp:changed');
	});

	it('derives the legacy key names without transformable literals', () => {
		expect(legacyWispKeyNames()).toEqual(['wisp', 'wisp:encoded']);
	});

	it('copies legacy keys to the new keys and removes them', async () => {
		const [legacyWisp, legacyEncoded] = legacyWispKeyNames();
		const s = renamedBuildStorage({
			[legacyWisp]: 'wss://a/wisp/',
			[legacyEncoded]: false
		});
		await migrateWispKeys(s.storage);
		expect(s.newStore.get(WISP_KEY)).toBe('wss://a/wisp/');
		expect(s.newStore.get(WISP_ENCODED_KEY)).toBe(false);
		expect(s.legacyStore.has(legacyWisp)).toBe(false);
		expect(s.legacyStore.has(legacyEncoded)).toBe(false);
	});

	it('copies only the legacy wisp key when no legacy encoded key exists', async () => {
		const [legacyWisp] = legacyWispKeyNames();
		const s = renamedBuildStorage({ [legacyWisp]: 'wss://a/wisp/' });
		await migrateWispKeys(s.storage);
		expect(s.newStore.get(WISP_KEY)).toBe('wss://a/wisp/');
		expect(s.newStore.has(WISP_ENCODED_KEY)).toBe(false);
		expect(s.legacyStore.has(legacyWisp)).toBe(false);
	});

	it('leaves a fresh profile untouched', async () => {
		const s = renamedBuildStorage({});
		await migrateWispKeys(s.storage);
		expect(s.legacyStore.size).toBe(0);
		expect(s.newStore.size).toBe(0);
	});

	it('does nothing when the new key already exists', async () => {
		const [legacyWisp] = legacyWispKeyNames();
		const s = renamedBuildStorage(
			{ [legacyWisp]: 'wss://old/' },
			{ [WISP_KEY]: 'wss://new/', [WISP_ENCODED_KEY]: true }
		);
		await migrateWispKeys(s.storage);
		expect(s.newStore.get(WISP_KEY)).toBe('wss://new/');
		expect(s.legacyStore.get(legacyWisp)).toBe('wss://old/');
	});

	it('preserves data while the legacy names still equal the current keys', async () => {
		const s = fakeStorage({ wisp: 'wss://a/wisp/', 'wisp:encoded': false });
		await migrateWispKeys(s.storage);
		expect(s.store.get(WISP_KEY)).toBe('wss://a/wisp/');
		expect(s.store.get(WISP_ENCODED_KEY)).toBe(false);
		expect(s.store.size).toBe(2);
	});

	it('never deletes the legacy keys before the new-key write succeeds', async () => {
		const [legacyWisp, legacyEncoded] = legacyWispKeyNames();
		const s = renamedBuildStorage({
			[legacyWisp]: 'wss://a/wisp/',
			[legacyEncoded]: false
		});
		let failWrites = true;
		const storage = s.storage;
		const setItem = storage.setItem.bind(storage);
		storage.setItem = (k: string, v: any) =>
			failWrites ? Promise.reject(new Error('write failed')) : setItem(k, v);
		await expect(migrateWispKeys(storage)).rejects.toThrow('write failed');
		expect(s.legacyStore.get(legacyWisp)).toBe('wss://a/wisp/');
		expect(s.legacyStore.get(legacyEncoded)).toBe(false);
		expect(s.newStore.size).toBe(0);
		// The failed run wrote nothing, so the profile is unchanged; retry
		// the migration over the same initial state.
		const retry = renamedBuildStorage({
			[legacyWisp]: 'wss://a/wisp/',
			[legacyEncoded]: false
		});
		await migrateWispKeys(retry.storage);
		expect(retry.newStore.get(WISP_KEY)).toBe('wss://a/wisp/');
		expect(retry.newStore.get(WISP_ENCODED_KEY)).toBe(false);
		expect(retry.legacyStore.has(legacyWisp)).toBe(false);
		expect(retry.legacyStore.has(legacyEncoded)).toBe(false);
	});
});
