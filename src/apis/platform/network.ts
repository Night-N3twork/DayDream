import * as networkTypes from "@apis/platform/types";
import { SettingsAPI } from "@apis/settings";
import { probeEndpoint } from "@core/shared/endpoint-fallback";

class NetworkAPI {
  private settings = new SettingsAPI();

  constructor() {
    this.settings = new SettingsAPI();
  }

  async getServerType(): Promise<string> {
    return (await this.settings.getItem("serverType")) || "wisp";
  }

  async setServerType(serverType: string): Promise<void> {
    return await this.settings.setItem("serverType", serverType);
  }

  async getServerAddress(): Promise<networkTypes.ServerAddressResponse | null> {
    return await this.settings.getItem(await this.getServerType());
  }

  async setServerAddress(address: string): Promise<void> {
    return await this.settings.setItem(await this.getServerType(), address);
  }

  async setRemoteProxyServer(server: string) {
    await this.settings.setItem("proxyServer", server);
  }

  async getRemoteProxyServer(): Promise<string | null> {
    return await this.settings.getItem("proxyServer");
  }

  genBaseServerURL(): string {
    const randomSubdomain = Array.from(
      crypto.getRandomValues(new Uint8Array(16)),
    )
      .map((b) => b.toString(36))
      .join("")
      .substring(0, 32);

    // Canonical generatable endpoint. `wisp` is not scrubbed, so the stable
    // `/wisp/` path the shared CDN serves ships verbatim.
    return `${randomSubdomain}.nightwisp.me.cdn.cloudflare.net/wisp/`;
  }

  async wsPing(
    server: string,
    options?: { signal: AbortSignal; timeoutMs: number },
  ): Promise<{ online: boolean; ping: number | string }> {
    const start = Date.now();
    const online = await probeEndpoint(server, {
      signal: options?.signal ?? new AbortController().signal,
      timeoutMs: Math.min(options?.timeoutMs ?? 5000, 5000),
    });
    return { online, ping: online ? Date.now() - start : "N/A" };
  }
}

export { NetworkAPI };
