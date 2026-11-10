/** Reachability policy only; opening a socket does not validate Wisp transport. */
export type EndpointPhase = 'cloudflare' | 'fixed-fallback' | 'generating' | 'connected' | 'failed' | 'cancelled';
export interface EndpointProgress { phase: EndpointPhase; attempt: number; elapsedMs: number; budgetMs?: number }
export type EndpointProbe = (url: string, options: { signal: AbortSignal; timeoutMs: number }) => Promise<boolean>;
export interface EndpointOptions {
  generateCloudflare(): string;
  generateDino?: () => string;
  signal?: AbortSignal;
  onProgress?: (progress: EndpointProgress) => void;
  probe?: EndpointProbe;
  /** Preserve a caller's native constructor when global WebSocket is wrapped. */
  Socket?: typeof WebSocket;
}

const PROBE_MS = 5000;
const DELAY_MS = 3000;
const BUDGET_MS = 120000;

export function probeEndpoint(url: string, options: { signal: AbortSignal; timeoutMs: number; Socket?: typeof WebSocket }): Promise<boolean> {
  return new Promise(resolve => {
    if (options.signal.aborted) { resolve(false); return; }
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (reachable: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
      if (socket) {
        socket.removeEventListener('open', onOpen);
        socket.removeEventListener('error', onError);
        socket.removeEventListener('close', onClose);
        try { socket.close(); } catch { /* A failed/closing native socket may throw. */ }
      }
      resolve(reachable);
    };
    const onOpen = () => finish(true);
    const onError = () => finish(false);
    const onClose = () => finish(false);
    const onAbort = () => finish(false);
    try {
      socket = new (options.Socket ?? globalThis.WebSocket)(url);
      socket.addEventListener('open', onOpen);
      socket.addEventListener('error', onError);
      socket.addEventListener('close', onClose);
      options.signal.addEventListener('abort', onAbort, { once: true });
      if (options.signal.aborted) { finish(false); return; }
      timer = setTimeout(() => finish(false), options.timeoutMs);
    } catch { finish(false); }
  });
}

/** Bounds even injected probes that throw, reject, or ignore cancellation. */
function boundedProbe(probe: EndpointProbe, url: string, signal: AbortSignal, timeoutMs: number): Promise<boolean> {
  return new Promise(resolve => {
    const controller = new AbortController();
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (reachable: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      controller.abort();
      resolve(reachable);
    };
    const onAbort = () => finish(false);
    if (signal.aborted) { finish(false); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(false), timeoutMs);
    try {
      Promise.resolve(probe(url, { signal: controller.signal, timeoutMs })).then(finish, () => finish(false));
    } catch { finish(false); }
  });
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    if (signal.aborted) { resolve(); return; }
    signal.addEventListener('abort', finish, { once: true });
    timer = setTimeout(finish, ms);
  });
}

function generateDino(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const label = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `wss://${label}.net.dino.icu/wisp/`;
}

export async function resolveGeneratedEndpoint(options: EndpointOptions): Promise<string> {
  const signal = options.signal ?? new AbortController().signal;
  const probe = options.probe ?? ((url, probeOptions) => probeEndpoint(url, { ...probeOptions, Socket: options.Socket }));
  const started = performance.now();
  let generationStarted: number | undefined;
  let attempt = 0;
  const checkActive = () => {
    if (signal.aborted) throw new DOMException('Endpoint resolution cancelled', 'AbortError');
  };
  const emit = (phase: EndpointPhase) => {
    options.onProgress?.({
      phase, attempt,
      elapsedMs: performance.now() - (generationStarted ?? started),
      ...(generationStarted === undefined ? {} : { budgetMs: BUDGET_MS }),
    });
  };
  const connected = (url: string) => {
    checkActive();
    emit('connected');
    checkActive();
    if (generationStarted !== undefined && performance.now() - generationStarted >= BUDGET_MS) {
      throw new Error('Endpoint generation deadline exceeded');
    }
    return url;
  };
  const check = async (url: string, phase: EndpointPhase, timeoutMs: number) => {
    checkActive();
    attempt++;
    emit(phase);
    checkActive();
    // Progress observers may run synchronously for part of the remaining budget.
    if (generationStarted !== undefined) {
      timeoutMs = Math.min(timeoutMs, BUDGET_MS - (performance.now() - generationStarted));
      if (timeoutMs <= 0) return false;
    }
    const reachable = await boundedProbe(probe, url, signal, timeoutMs);
    checkActive();
    return reachable;
  };
  try {
    checkActive();
    const cloudflare = options.generateCloudflare();
    if (await check(cloudflare, 'cloudflare', PROBE_MS)) return connected(cloudflare);
    const fixed = 'wss://TmlnaHROZXR3b3JrV2lucw.net.dino.icu/wisp/';
    if (await check(fixed, 'fixed-fallback', PROBE_MS)) return connected(fixed);
    generationStarted = performance.now();
    const endpoint = (options.generateDino ?? generateDino)();
    const remaining = () => BUDGET_MS - (performance.now() - generationStarted!);
    while (remaining() > 0) {
      const reachable = await check(endpoint, 'generating', Math.min(PROBE_MS, remaining()));
      if (remaining() <= 0) break;
      if (reachable) return connected(endpoint);
      await delay(Math.min(DELAY_MS, remaining()), signal);
      checkActive();
    }
    throw new Error('Endpoint generation deadline exceeded');
  } catch (error) {
    emit(signal.aborted ? 'cancelled' : 'failed');
    throw error;
  }
}
