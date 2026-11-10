import { ServiceWorkerSettings } from './settings';

/** Real settings facade with deterministic, network/filesystem-free executor IO. */
export function createWispTestStore(initial: Record<string, unknown> = {}) {
	const values = new Map(Object.entries(initial));
	const hooks: {
		beforeWrite?: (key: string, value: unknown) => Promise<void>;
		afterWrite?: (key: string, value: unknown) => void;
	} = {};
	const settings = new ServiceWorkerSettings({
		async execute(request) {
			const key = request.key!;
			if (request.operation === 'getItem') return values.get(key) ?? null;
			if (request.operation === 'setItem') {
				await hooks.beforeWrite?.(key, request.value);
				values.set(key, request.value);
				hooks.afterWrite?.(key, request.value);
				return request.value;
			}
			if (request.operation === 'removeItem') {
				values.delete(key);
				return;
			}
			throw new Error(
				`Unexpected test storage operation: ${request.operation}`
			);
		}
	});
	return Object.assign(settings, { values, hooks });
}
