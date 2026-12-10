/**
 * Centralized wisp settings keys.
 *
 * Every `'wisp'`, `'wisp:encoded'` and `'wisp:changed'` literal in the
 * codebase routes through these constants so the build-time evasion
 * transform can rename the stored keys and event name consistently in
 * build output (see the lightspeed evasion-hardening plan).
 *
 * The legacy names are derived via `atob` rather than string literals so
 * the transform cannot rewrite them into the new names — they must keep
 * matching the keys written by builds from before the constants existed.
 */

/** Settings key holding the active WISP endpoint URL. */
export const WISP_KEY = 'wisp';

/** Settings key holding whether the WISP endpoint uses the encoded route. */
export const WISP_ENCODED_KEY = 'wisp:encoded';

/** Event name emitted/listened to when the WISP endpoint changes. */
export const WISP_CHANGED_EVENT = 'wisp:changed';

/** Storage facade subset the legacy-key migration needs. */
export interface WispKeyMigrationStorage {
	getItem(key: string): Promise<any>;
	setItem(key: string, value: any): Promise<any>;
	removeItem(key: string): Promise<any>;
}

/** The pre-constants key names older builds wrote, kept transform-proof. */
export function legacyWispKeyNames(): [string, string] {
	return [atob('d2lzcA=='), atob('d2lzcDplbmNvZGVk')];
}

/**
 * Copy wisp settings written by pre-constants builds over to the
 * current keys. Copy-then-delete: the legacy keys are removed only
 * after the writes under the new keys succeed, so a failed write never
 * loses the saved endpoint.
 */
export async function migrateWispKeys(
	storage: WispKeyMigrationStorage
): Promise<void> {
	const current = await storage.getItem(WISP_KEY);
	if (current != null) return;
	const [legacyWispKey, legacyEncodedKey] = legacyWispKeyNames();
	const legacyWisp = await storage.getItem(legacyWispKey);
	if (legacyWisp == null) return;
	await storage.setItem(WISP_KEY, legacyWisp);
	const legacyEncoded = await storage.getItem(legacyEncodedKey);
	if (legacyEncoded != null) {
		await storage.setItem(WISP_ENCODED_KEY, legacyEncoded);
	}
	await storage.removeItem(legacyWispKey);
	await storage.removeItem(legacyEncodedKey);
}
