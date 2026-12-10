import {
	probeEndpoint,
	resolveGeneratedEndpoint,
	type EndpointOptions,
	type EndpointProgress
} from '@core/shared/endpoint-fallback';
import { WISP_ENCODED_KEY, WISP_KEY } from '@core/shared/wisp-keys';
import type { GeneratedWispCommit } from './settings';

interface WispSettings {
	getItem<T>(key: string): Promise<T | null>;
	setItem<T>(key: string, value: T): Promise<T>;
	commitGeneratedWisp(
		url: string,
		options: GeneratedWispCommit
	): Promise<boolean>;
}

class WispManager {
	private readonly settingsStore: WispSettings;
	private selected?: string;
	private pending?: Promise<boolean>;
	private publication: Promise<unknown> = Promise.resolve();
	private run?: {
		controller: AbortController;
		consumers: Set<{ progress?: (value: EndpointProgress) => void }>;
		promise: Promise<string>;
		last?: EndpointProgress;
	};

	constructor(
		settingsStore: WispSettings,
		private readonly deps: Partial<EndpointOptions> = {}
	) {
		this.settingsStore = settingsStore;
	}

	generateRandomString(): string {
		const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
		const length = 16 + Math.floor(Math.random() * 17);
		let result = '';
		for (let i = 0; i < length; i++) {
			result += chars[Math.floor(Math.random() * chars.length)];
		}
		return result;
	}

	// encodedPath() removed with the encoded/framed route disable; kept
	// as a comment so re-enabling is a two-line diff.

	private canConnect(url: string): Promise<boolean> {
		return probeEndpoint(url, {
			signal: new AbortController().signal,
			timeoutMs: 5000,
			Socket: this.deps.Socket
		});
	}

	private hostOverride(): string | undefined {
		const override = (self as { __ddxOverrideWisp?: unknown })
			.__ddxOverrideWisp;
		return typeof override === 'string' && override ? override : undefined;
	}

	private usableWisp(value: string | null): string | null {
		if (!value) return null;
		try {
			const parsed = new URL(value);
			return parsed.host === self.location.host &&
				parsed.pathname !== '/wisp/'
				? null
				: value;
		} catch {
			return null;
		}
	}

	/** One generated run, with independent cancellation for every port/transport owner. */
	resolveGenerated(
		options: {
			signal?: AbortSignal;
			onProgress?: (value: EndpointProgress) => void;
			fresh?: boolean;
		} = {}
	): Promise<string> {
		const { signal, onProgress } = options;
		if (signal?.aborted)
			return Promise.reject(new DOMException('Cancelled', 'AbortError'));
		if (!this.run && this.selected && !options.fresh)
			return Promise.resolve(this.selected);
		if (!this.run) {
			const controller = new AbortController();
			const consumers = new Set<{
				progress?: (value: EndpointProgress) => void;
			}>();
			const run = {
				controller,
				consumers,
				promise: null! as Promise<string>,
				last: undefined as EndpointProgress | undefined
			};
			this.run = run;
			run.promise = Promise.resolve()
				.then(() =>
					resolveGeneratedEndpoint({
						...this.deps,
						generateCloudflare:
							this.deps.generateCloudflare ??
							(() =>
								`wss://${this.generateRandomString()}.nightwisp.me.cdn.cloudflare.net/wisp/`),
						signal: controller.signal,
						onProgress: value => {
							run.last = value;
							if (this.run === run && !controller.signal.aborted)
								for (const consumer of consumers) {
									try {
										consumer.progress?.(value);
									} catch {
										/* One closed subscriber must not fail every owner. */
									}
								}
						}
					})
				)
				.then(url => {
					// OPFS writes cannot be cancelled once started. Serialize publication so
					// an old write can never finish after the next run's endpoint write.
					const publication = this.publication.then(async () => {
						const active = () => {
							if (controller.signal.aborted || this.run !== run)
								throw new DOMException(
									'Cancelled',
									'AbortError'
								);
						};
						active();
						const current =
							await this.settingsStore.getItem<string>(WISP_KEY);
						active();
						// Page and worker settings are separate. A page's automatic
						// request must not replace the worker's host/custom/local route.
						if (
							this.hostOverride() ||
							(this.usableWisp(current) &&
								current !== this.selected)
						)
							return url;
						const committed =
							await this.settingsStore.commitGeneratedWisp(url, {
								expected: current,
								signal: controller.signal,
								isCurrent: () =>
									this.run === run && !this.hostOverride()
							});
						active();
						if (committed) this.selected = url;
						return url;
					});
					this.publication = publication.catch(() => {});
					return publication;
				})
				.finally(() => {
					if (this.run === run) this.run = undefined;
				});
		}
		const run = this.run;
		return new Promise((resolve, reject) => {
			const consumer = { progress: onProgress };
			run.consumers.add(consumer);
			const detach = () => {
				signal?.removeEventListener('abort', cancel);
				run.consumers.delete(consumer);
			};
			const cancel = () => {
				detach();
				if (!run.consumers.size && this.run === run) {
					this.run = undefined;
					run.controller.abort();
				}
				reject(new DOMException('Cancelled', 'AbortError'));
			};
			signal?.addEventListener('abort', cancel, { once: true });
			if (run.last) {
				try {
					onProgress?.(run.last);
				} catch {
					/* Isolate observers on replay too. */
				}
			}
			run.promise.then(
				url => {
					detach();
					if (!signal?.aborted) resolve(url);
				},
				error => {
					detach();
					reject(error);
				}
			);
		});
	}

	/**
	 * Probe the server for a working WISP endpoint. Encoded/framed route is
	 * currently disabled (per operator request); we only try plain `/wisp/`
	 * so failures propagate quickly instead of spamming setTransports().
	 */
	async probeServer(): Promise<{ url: string; encoded: boolean } | null> {
		const proto = self.location.protocol === 'https:' ? 'wss:' : 'ws:';
		const url = `${proto}//${self.location.host}/wisp/`;
		if (await this.canConnect(url)) {
			console.log(`[DDXWorker] Server /wisp/ endpoint found at ${url}`);
			return { url, encoded: false };
		}
		console.log('[DDXWorker] Server /wisp/ endpoint not available');
		return null;
	}

	/**
	 * @deprecated Use `probeServer()` — this method exists only for backward
	 * compatibility with callers that just want a boolean plain-endpoint check.
	 */
	checkServerWisp(): Promise<boolean> {
		const proto = self.location.protocol === 'https:' ? 'wss:' : 'ws:';
		const url = `${proto}//${self.location.host}/wisp/`;
		return this.canConnect(url).then(ok => {
			if (ok) {
				console.log(
					`[DDXWorker] Server /wisp/ endpoint found at ${url}`
				);
			} else {
				console.log('[DDXWorker] Server /wisp/ endpoint not available');
			}
			return ok;
		});
	}

	ensureWisp(): Promise<boolean> {
		if (!this.pending)
			this.pending = this.ensure().finally(() => {
				this.pending = undefined;
			});
		return this.pending;
	}

	private async ensure(): Promise<boolean> {
		try {
			// Terbium TAPP: src/terbium/boot.ts posts `ddx:wisp-override`
			// to the SW. The message handler in sw/index.ts caches the URL
			// on `self.__ddxOverrideWisp`. Honor it before consulting
			// settings — Terbium's Wisp takes precedence.
			const override = this.hostOverride();
			if (override) {
				await this.settingsStore.setItem(WISP_KEY, override);
				await this.settingsStore.setItem(WISP_ENCODED_KEY, false);
				console.log(
					`[DDXWorker] Using Terbium-provided WISP: ${override}`
				);
				if (this.hostOverride() && this.hostOverride() !== override)
					return this.ensure();
				return true;
			}

			let wispUrl = this.usableWisp(
				await this.settingsStore.getItem<string>(WISP_KEY)
			);
			console.log(`[DDXWorker] ensureWisp: current value = ${wispUrl}`);

			if (!wispUrl) {
				if (this.run) {
					await this.resolveGenerated();
					// The host may have become authoritative while this shared
					// selection was awaiting its probe or publication transaction.
					if (this.hostOverride()) return this.ensure();
					return !!this.usableWisp(
						await this.settingsStore.getItem<string>(WISP_KEY)
					);
				}
				const probe = await this.probeServer();

				if (probe) {
					wispUrl = probe.url;
					await this.settingsStore.setItem(WISP_KEY, wispUrl);
					await this.settingsStore.setItem(
						WISP_ENCODED_KEY,
						probe.encoded
					);
					console.log(
						`[DDXWorker] Using ${probe.encoded ? 'encoded' : 'plain'} WISP endpoint: ${wispUrl}`
					);
				} else {
					wispUrl = await this.resolveGenerated();
					console.log(
						`[DDXWorker] Generated WISP server: ${wispUrl}`
					);
				}
			}

			if (this.hostOverride()) return this.ensure();
			return true;
		} catch (err) {
			console.error('[DDXWorker] ensureWisp failed:', err);
			return false;
		}
	}

	/**
	 * Synchronously synthesises a fallback WISP URL without touching
	 * settings or the network. Used by the shared transport module as a
	 * `defaultWisp` provider when the `wisp` setting is missing — this
	 * avoids re-running the full `ensureWisp` probe on every fetch.
	 *
	 * Called after ensureWisp() by worker transport use; successful selection
	 * is already in settings. This retains the existing local default provider.
	 */
	computeWispUrl(): string {
		const proto = self.location.protocol === 'https:' ? 'wss:' : 'ws:';
		return `${proto}//${self.location.host}/wisp/`;
	}
}

export { WispManager };
