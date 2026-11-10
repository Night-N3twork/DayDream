import type { WispManager } from './wisp';

type ClientInfo = { id: string; type: string; url: string };
type ClientsLookup = {
	get(id: string): Promise<ClientInfo | undefined>;
	matchAll(options: {
		type: 'window';
		includeUncontrolled: false;
	}): Promise<readonly ClientInfo[]>;
};

/** Authorization uses the worker's actual controlled-client registry, never payload URLs. */
export async function isOwnedEndpointClient(
	source: unknown,
	clients: ClientsLookup,
	scope: string
): Promise<boolean> {
	try {
		const candidate = source as Partial<ClientInfo> | null;
		if (
			!candidate ||
			candidate.type !== 'window' ||
			typeof candidate.id !== 'string'
		)
			return false;
		const actual = await clients.get(candidate.id);
		if (
			!actual ||
			actual.id !== candidate.id ||
			actual.type !== 'window' ||
			actual.url !== candidate.url
		)
			return false;
		if (
			!(
				await clients.matchAll({
					type: 'window',
					includeUncontrolled: false
				})
			).some(client => client.id === actual.id)
		)
			return false;
		const url = new URL(actual.url),
			root = new URL(scope);
		if (
			url.origin !== root.origin ||
			!url.pathname.startsWith(root.pathname)
		)
			return false;
		const route = url.pathname.slice(root.pathname.length);
		return /^(?:|index\.(?:html|svg)|app\/(?:|index\.(?:html|svg))|internal\/(?:settings|settingsOld)\/(?:|index\.html))$/.test(
			route
		);
	} catch {
		return false;
	}
}

export async function handleEndpointRequest(
	event: {
		data?: { type?: string; fresh?: unknown };
		source?: unknown;
		ports?: readonly MessagePort[];
	},
	clients: ClientsLookup,
	scope: string,
	manager: WispManager
): Promise<void> {
	if (event.data?.type !== 'resolve-generated-endpoint') return;
	const port = event.ports?.[0];
	if (!port) return;
	if (!(await isOwnedEndpointClient(event.source, clients, scope))) {
		port.postMessage({
			type: 'endpoint-error',
			message: 'Unauthorized client'
		});
		port.close();
		return;
	}
	const controller = new AbortController();
	const cancel = () => controller.abort();
	const send = (message: unknown) => {
		try {
			port.postMessage(message);
		} catch {
			cancel();
		}
	};
	// A crashed/navigated-away document may never deliver pagehide or a port error.
	// The registry check detaches only this subscriber, not other live pages.
	let checking = false;
	const timer = setInterval(async () => {
		if (checking || controller.signal.aborted) return;
		checking = true;
		try {
			if (!(await isOwnedEndpointClient(event.source, clients, scope)))
				cancel();
		} catch {
			cancel();
		} finally {
			checking = false;
		}
	}, 1000);
	port.onmessage = message => {
		if (message.data?.type === 'cancel') cancel();
	};
	port.onmessageerror = cancel;
	port.start();
	try {
		const url = await manager.resolveGenerated({
			signal: controller.signal,
			fresh: event.data.fresh === true,
			onProgress: progress => {
				if (!controller.signal.aborted)
					send({ type: 'server-connection-status', progress });
			}
		});
		if (!controller.signal.aborted) send({ type: 'endpoint-result', url });
	} catch (error) {
		if (!controller.signal.aborted)
			send({
				type: 'endpoint-error',
				message:
					error instanceof Error
						? error.message
						: 'Endpoint resolution failed'
			});
	} finally {
		clearInterval(timer);
		port.onmessage = null;
		port.onmessageerror = null;
		port.close();
	}
}
