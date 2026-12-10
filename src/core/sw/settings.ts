import { getScopedNightFs } from '@apis/data/scopedNightFs';
import type { StorageWorkerRequest } from '@apis/data/storageWorkerProtocol';
import {
	StorageWorkerService,
	type StorageFileSystem
} from '@apis/data/storageWorkerService';
import {
	migrateWispKeys,
	WISP_ENCODED_KEY,
	WISP_KEY
} from '@core/shared/wisp-keys';

export interface StorageRequestExecutor {
	execute(request: StorageWorkerRequest): Promise<unknown>;
}

export interface GeneratedWispCommit {
	expected: string | null;
	signal: AbortSignal;
	isCurrent(): boolean;
}

// Service-worker settings live under /app/sw-settings/ in OPFS so the
// scoped NightFS has its own .TFS_STORE and never races the profile
// buckets, the logger, the SW HTTP cache, or the extension store.
function createLocalExecutor(): StorageRequestExecutor {
	const nfs = getScopedNightFs('app/sw-settings');
	const fileSystem = nfs.init.then(
		() => nfs.core.fs as unknown as StorageFileSystem
	);
	return new StorageWorkerService(fileSystem, null, '__sw__');
}

export class ServiceWorkerSettings {
	private nextId = 1;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly executor: StorageRequestExecutor = createLocalExecutor(),
		private readonly filePath = '/settings.json',
		private readonly folderPath = '/'
	) {}

	async getItem<T>(key: string): Promise<T | null> {
		return this.enqueue(() =>
			this.execute('getItem', key)
		) as Promise<T | null>;
	}

	async setItem<T>(key: string, value: T): Promise<T> {
		return this.enqueue(() =>
			this.execute('setItem', key, value)
		) as Promise<T>;
	}

	/** One logical publication: ordinary reads/writes cannot observe a cancelled save
	 * or interleave with its rollback. Uses the existing local executor, not new IPC. */
	commitGeneratedWisp(
		url: string,
		options: GeneratedWispCommit
	): Promise<boolean> {
		return this.enqueue(async () => {
			const active = () => !options.signal.aborted && options.isCurrent();
			// Carry wisp settings written by pre-constants builds over to
			// the current keys before anything reads or writes them. Runs
			// through the raw executor (this transaction already holds the
			// queue) so the SW and the page share one key mapping.
			await migrateWispKeys({
				getItem: key => this.execute('getItem', key),
				setItem: (key, value) => this.execute('setItem', key, value),
				removeItem: key => this.execute('removeItem', key)
			});
			const previous = await this.execute('getItem', WISP_KEY);
			if (!active() || previous !== options.expected) return false;
			const encoded = await this.execute('getItem', WISP_ENCODED_KEY);
			if (!active()) return false;
			const restore = async () => {
				await this.execute(
					previous == null ? 'removeItem' : 'setItem',
					WISP_KEY,
					previous
				);
				await this.execute(
					encoded == null ? 'removeItem' : 'setItem',
					WISP_ENCODED_KEY,
					encoded
				);
			};
			try {
				await this.execute('setItem', WISP_KEY, url);
				if (active())
					await this.execute('setItem', WISP_ENCODED_KEY, false);
				if (active()) return true;
			} catch (error) {
				await restore();
				throw error;
			}
			await restore();
			return false;
		});
	}

	private enqueue<T>(operation: () => Promise<T>): Promise<T> {
		const result = this.queue.then(operation);
		this.queue = result.catch(() => {});
		return result;
	}

	private execute(
		operation: 'getItem' | 'setItem' | 'removeItem',
		key: string,
		value?: unknown
	): Promise<unknown> {
		return this.executor.execute({
			id: this.nextId++,
			operation,
			filePath: this.filePath,
			folderPath: this.folderPath,
			key,
			...(operation === 'setItem' ? { value } : {})
		});
	}
}
