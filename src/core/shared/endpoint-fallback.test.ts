// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { probeEndpoint, resolveGeneratedEndpoint, type EndpointProbe, type EndpointProgress } from './endpoint-fallback';

const cf = 'wss://fixture.nightwisp.me.cdn.cloudflare.net/wisp/';
const fixed = 'wss://TmlnaHROZXR3b3JrV2lucw.net.dino.icu/wisp/';
const dino = 'wss://fixture.net.dino.icu/wisp/';
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const outcome = (promise: Promise<string>) => promise.then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(0); });
afterEach(() => { expect(vi.getTimerCount()).toBe(0); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('generated endpoint policy', () => {
  it.each([1, 2])('returns only a reachable endpoint after exactly %i probes', async count => {
    const calls: string[] = [];
    const progress: EndpointProgress[] = [];
    const generateCloudflare = vi.fn(() => cf);
    const generateDino = vi.fn(() => dino);
    const result = await resolveGeneratedEndpoint({ generateCloudflare, generateDino, onProgress: p => progress.push(p), probe: async (url, { timeoutMs }) => {
      calls.push(url); expect(timeoutMs).toBe(5000); return calls.length === count;
    } });
    expect(result).toBe(count === 1 ? cf : fixed);
    expect(calls).toEqual(count === 1 ? [cf] : [cf, fixed]);
    expect(generateCloudflare).toHaveBeenCalledTimes(1);
    expect(generateDino).not.toHaveBeenCalled();
    expect(progress.map(p => p.phase)).toEqual(count === 1 ? ['cloudflare', 'connected'] : ['cloudflare', 'fixed-fallback', 'connected']);
  });

  it('creates one cryptographic DNS label and reuses it for every generated retry', async () => {
    const random = vi.spyOn(globalThis.crypto, 'getRandomValues');
    const calls: string[] = [];
    const pending = resolveGeneratedEndpoint({ generateCloudflare: () => cf, probe: async url => { calls.push(url); return calls.length === 5; } });
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(calls.slice(0, 2)).toEqual([cf, fixed]);
    expect(calls.slice(2)).toEqual([result, result, result]);
    expect(random).toHaveBeenCalledTimes(1);
    expect(new URL(result).hostname).toMatch(/^[a-z0-9-]+\.net\.dino\.icu$/);
    for (const url of calls) { expect(new URL(url).protocol).toBe('wss:'); expect(new URL(url).pathname).toBe('/wisp/'); }
  });

  it('succeeds at 119 seconds and clamps the final probe to the remaining budget', async () => {
    const calls: Array<{ at: number; timeout: number }> = [];
    const progress: EndpointProgress[] = [];
    const pending = resolveGeneratedEndpoint({ generateCloudflare: () => cf, generateDino: () => dino, onProgress: p => progress.push(p), probe: async (url, { timeoutMs }) => {
      if (url !== dino) return false;
      calls.push({ at: Date.now(), timeout: timeoutMs });
      if (Date.now() === 117000) { await new Promise(resolve => setTimeout(resolve, 2000)); return true; }
      return false;
    } });
    await vi.advanceTimersByTimeAsync(119000);
    expect(await pending).toBe(dino);
    expect(calls.at(-1)).toEqual({ at: 117000, timeout: 3000 });
    expect(progress.at(-1)).toMatchObject({ phase: 'connected', elapsedMs: 119000, budgetMs: 120000 });
  });

  it('rejects at the exact generation deadline, clamps sleep, and never probes afterward', async () => {
    const calls: Array<{ at: number; timeout: number }> = [];
    const progress: EndpointProgress[] = [];
    const pending = outcome(resolveGeneratedEndpoint({ generateCloudflare: () => cf, generateDino: () => dino, onProgress: p => progress.push(p), probe: async (url, { timeoutMs }) => {
      if (url !== dino) return false;
      calls.push({ at: Date.now(), timeout: timeoutMs });
      if (Date.now() === 117000) await new Promise(resolve => setTimeout(resolve, 1000));
      return false;
    } }));
    await vi.advanceTimersByTimeAsync(119999);
    expect(progress.at(-1)?.phase).toBe('generating');
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).error).toBeInstanceOf(Error);
    expect(calls.at(-1)).toEqual({ at: 117000, timeout: 3000 });
    expect(progress.at(-1)).toMatchObject({ phase: 'failed', elapsedMs: 120000, budgetMs: 120000 });
    const count = calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(calls).toHaveLength(count);
  });

  it('rejects a successful result arriving exactly at the deadline', async () => {
    const pending = outcome(resolveGeneratedEndpoint({ generateCloudflare: () => cf, generateDino: () => dino, probe: async url => {
      if (url !== dino) return false;
      if (Date.now() === 117000) { await new Promise(resolve => setTimeout(resolve, 3000)); return true; }
      return false;
    } }));
    await vi.advanceTimersByTimeAsync(120000);
    expect((await pending).error).toBeInstanceOf(Error);
  });

  it('does not start a probe if progress delivery consumes the remaining generation budget', async () => {
    const calls: string[] = [];
    const pending = outcome(resolveGeneratedEndpoint({ generateCloudflare: () => cf, generateDino: () => dino,
      onProgress: p => { if (p.phase === 'generating') vi.advanceTimersByTime(120000); },
      probe: async url => { calls.push(url); return false; },
    }));
    await flush();
    expect((await pending).error).toBeInstanceOf(Error);
    expect(calls).toEqual([cf, fixed]);
  });

  it.each([120000, 120001])('rejects when connected progress consumes the generation budget at %i ms', async elapsed => {
    const progress: EndpointProgress[] = [];
    const calls: string[] = [];
    const result = await outcome(resolveGeneratedEndpoint({ generateCloudflare: () => cf, generateDino: () => dino,
      onProgress: p => { progress.push(p); if (p.phase === 'connected') vi.advanceTimersByTime(elapsed); },
      probe: async url => { calls.push(url); return url === dino; },
    }));
    expect(result.value).toBeUndefined();
    expect(result.error?.message).toBe('Endpoint generation deadline exceeded');
    expect(calls).toEqual([cf, fixed, dino]);
    expect(progress.map(p => p.phase)).toEqual(['cloudflare', 'fixed-fallback', 'generating', 'connected', 'failed']);
    expect(progress.at(-1)).toMatchObject({ elapsedMs: elapsed, budgetMs: 120000 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([1, 2])('keeps initial-stage success %i outside the generation deadline after connected progress', async count => {
    let calls = 0;
    const result = await resolveGeneratedEndpoint({ generateCloudflare: () => cf,
      onProgress: p => { if (p.phase === 'connected') vi.advanceTimersByTime(120001); },
      probe: async () => ++calls === count,
    });
    expect(result).toBe(count === 1 ? cf : fixed);
    expect(calls).toBe(count);
  });

  it('preserves cancellation precedence when connected progress also exhausts the generation budget', async () => {
    const controller = new AbortController();
    const progress: EndpointProgress[] = [];
    const result = await outcome(resolveGeneratedEndpoint({ generateCloudflare: () => cf, generateDino: () => dino, signal: controller.signal,
      onProgress: p => { progress.push(p); if (p.phase === 'connected') { vi.advanceTimersByTime(120001); controller.abort(); } },
      probe: async url => url === dino,
    }));
    expect(result.value).toBeUndefined();
    expect(result.error?.name).toBe('AbortError');
    expect(progress.at(-1)?.phase).toBe('cancelled');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('measures the generation deadline after both bounded initial probes', async () => {
    const calls: Array<{ url: string; at: number }> = [];
    const signals: AbortSignal[] = [];
    const pending = outcome(resolveGeneratedEndpoint({ generateCloudflare: () => cf, generateDino: () => dino, probe: (url, { signal }) => {
      calls.push({ url, at: Date.now() }); signals.push(signal); return new Promise(() => {});
    } }));
    await vi.advanceTimersByTimeAsync(129999);
    expect(calls.slice(0, 3)).toEqual([{ url: cf, at: 0 }, { url: fixed, at: 5000 }, { url: dino, at: 10000 }]);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).error).toBeInstanceOf(Error);
    expect(signals.every(signal => signal.aborted)).toBe(true);
    expect(calls.every(call => call.at < 130000)).toBe(true);
  });

  it.each(['reject', 'throw'] as const)('treats a %s from an injected probe as a failed attempt', async mode => {
    let count = 0;
    const probe: EndpointProbe = () => { if (++count === 1) { if (mode === 'throw') throw new Error('fixture'); return Promise.reject(new Error('fixture')); } return Promise.resolve(true); };
    expect(await resolveGeneratedEndpoint({ generateCloudflare: () => cf, probe })).toBe(fixed);
    expect(count).toBe(2);
  });

  it.each(['probing', 'sleeping'] as const)('aborts while %s and fences late results/progress', async mode => {
    const controller = new AbortController();
    const progress: EndpointProgress[] = [];
    let late: ((value: boolean) => void) | undefined;
    let probeSignal: AbortSignal | undefined;
    let calls = 0;
    const pending = outcome(resolveGeneratedEndpoint({ generateCloudflare: () => cf, generateDino: () => dino, signal: controller.signal, onProgress: p => progress.push(p), probe: (_url, { signal }) => {
      calls++; probeSignal = signal;
      return mode === 'probing' ? new Promise(resolve => { late = resolve; }) : Promise.resolve(false);
    } }));
    await flush();
    controller.abort();
    expect((await pending).error?.name).toBe('AbortError');
    expect(probeSignal?.aborted).toBe(true);
    expect(progress.at(-1)?.phase).toBe('cancelled');
    const snapshot = [...progress]; const count = calls;
    late?.(true);
    await vi.advanceTimersByTimeAsync(200000);
    expect(progress).toEqual(snapshot); expect(calls).toBe(count);
  });

  it('does not generate or probe for an already cancelled run', async () => {
    const controller = new AbortController(); controller.abort();
    const generateCloudflare = vi.fn(() => cf); const probe = vi.fn(async () => true);
    const result = await outcome(resolveGeneratedEndpoint({ generateCloudflare, probe, signal: controller.signal }));
    expect(result.error?.name).toBe('AbortError'); expect(generateCloudflare).not.toHaveBeenCalled(); expect(probe).not.toHaveBeenCalled();
  });

  it('fences cancellation triggered by a progress callback before probing', async () => {
    const controller = new AbortController(); const probe = vi.fn(async () => true);
    const result = await outcome(resolveGeneratedEndpoint({ generateCloudflare: () => cf, signal: controller.signal, probe, onProgress: p => { if (p.phase === 'cloudflare') controller.abort(); } }));
    expect(result.error?.name).toBe('AbortError'); expect(probe).not.toHaveBeenCalled();
  });
});

// Only the external socket is controlled: production listener/timer ownership stays real.
class ControlledSocket extends EventTarget {
  static instances: ControlledSocket[] = [];
  listeners = new Set<EventListenerOrEventListenerObject>();
  closed = 0;
  constructor(readonly url: string) { super(); ControlledSocket.instances.push(this); }
  override addEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: AddEventListenerOptions | boolean) { if (callback) this.listeners.add(callback); super.addEventListener(type, callback, options); }
  override removeEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: EventListenerOptions | boolean) { if (callback) this.listeners.delete(callback); super.removeEventListener(type, callback, options); }
  close() { this.closed++; }
}
const Socket = ControlledSocket as unknown as typeof WebSocket;

describe('native socket probe', () => {
  beforeEach(() => { ControlledSocket.instances = []; });
  it.each(['open', 'error', 'close', 'timeout', 'abort'] as const)('settles on %s, closes the socket and removes listeners', async event => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const pending = probeEndpoint(cf, { signal: controller.signal, timeoutMs: 5000, Socket });
    const socket = ControlledSocket.instances[0];
    expect(socket.url).toBe(cf);
    if (event === 'timeout') await vi.advanceTimersByTimeAsync(5000);
    else if (event === 'abort') controller.abort();
    else socket.dispatchEvent(new Event(event));
    expect(await pending).toBe(event === 'open');
    expect(socket.closed).toBe(1); expect(socket.listeners.size).toBe(0);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    socket.dispatchEvent(new Event('open'));
    expect(socket.closed).toBe(1);
  });

  it('returns false if construction throws without leaving timers', async () => {
    class ThrowingSocket { constructor() { throw new Error('fixture'); } }
    expect(await probeEndpoint(cf, { signal: new AbortController().signal, timeoutMs: 5000, Socket: ThrowingSocket as unknown as typeof WebSocket })).toBe(false);
  });

  it('does not construct a socket after cancellation', async () => {
    const controller = new AbortController(); controller.abort();
    expect(await probeEndpoint(cf, { signal: controller.signal, timeoutMs: 5000, Socket })).toBe(false);
    expect(ControlledSocket.instances).toHaveLength(0);
  });

  it('passes an injected native constructor through the resolver without using global WebSocket', async () => {
    const pending = resolveGeneratedEndpoint({ generateCloudflare: () => cf, Socket });
    ControlledSocket.instances[0].dispatchEvent(new Event('open'));
    expect(await pending).toBe(cf);
    expect(ControlledSocket.instances[0].closed).toBe(1);
    expect(ControlledSocket.instances[0].listeners.size).toBe(0);
  });
});
