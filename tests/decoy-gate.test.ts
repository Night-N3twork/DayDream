/**
 * UA-gated educational decoy gate (srv/router.ts).
 *
 * Non-browser agents (curl, scanners — anything whose User-Agent does not
 * contain "Mozilla/") must receive the educational decoy page instead of the
 * app shell. Real browsers (UA contains "Mozilla/") are served unchanged.
 *
 * The gate is User-Agent-based ONLY: Accept / Accept-Language headers are
 * deliberately proven irrelevant (curl with browser-identical Accept headers
 * still gets the decoy).
 *
 * The decoy asset lives at the CO-LOCATED build path dist/app/decoy/index.html
 * (Vite copies public/decoy/ to dist/decoy/, then the ddx-colocate-app plugin
 * moves it under dist/app/ — the same tree srv/router.ts reads at runtime).
 * The stub/backup/restore below targets that path and preserves any
 * pre-existing real decoy page: only what this test creates is deleted.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import path from "node:path";
import fs from "node:fs";
import { router, wantsDecoy } from "../srv/router";

const DIST_DIR = path.join(process.cwd(), "dist");
// Co-located layout: the built decoy ships under dist/app/ (ddx-colocate-app).
const DECOY_DIR = path.join(DIST_DIR, "app", "decoy");
const DECOY_FILE = path.join(DECOY_DIR, "index.html");

const DECOY_MARKER = "DECOY-STUB-MARKER-note-length-trainer";
// The real landing.html ships with this title; served to browsers unchanged.
const APP_SHELL_MARKER = "<title>Dashboard</title>";
// A stable string that exists ONLY in the real built decoy page (the stub has
// no <h2> sections) — pins the integration against the actual shipped asset.
const REAL_DECOY_MARKER = "<h2>What Note Length Means";

const STUB_HTML =
  `<!doctype html><html><head><title>Note Length Trainer</title></head>` +
  `<body>${DECOY_MARKER}</body></html>`;

const CURL_UA = "curl/8.5.0";
const CHROME_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

let app: FastifyInstance;
let createdDecoyDir = false;
// Preserve any pre-existing dist/app/decoy/index.html (e.g. the real one
// shipped by a vite build): back it up before stubbing and restore it on
// cleanup, so the test only ever deletes what it created.
let preExistingDecoy: string | null = null;

beforeAll(async () => {
  if (fs.existsSync(DECOY_FILE)) {
    preExistingDecoy = fs.readFileSync(DECOY_FILE, "utf8");
  }
  if (!fs.existsSync(DECOY_DIR)) {
    fs.mkdirSync(DECOY_DIR, { recursive: true });
    createdDecoyDir = true;
  }
  // Stub the decoy asset the router reads once at registration.
  fs.writeFileSync(DECOY_FILE, STUB_HTML);

  app = Fastify();
  await app.register(router);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  if (preExistingDecoy !== null) {
    // Restore the pre-existing decoy (e.g. dist's real decoy page).
    fs.writeFileSync(DECOY_FILE, preExistingDecoy);
  } else {
    fs.rmSync(DECOY_FILE, { force: true });
  }
  if (createdDecoyDir) fs.rmSync(DECOY_DIR, { recursive: true, force: true });
});

describe("wantsDecoy() pure helper", () => {
  it("wants the decoy for a UA-less request", () => {
    expect(wantsDecoy("/", undefined)).toBe(true);
  });

  it("wants the decoy for curl and other non-Mozilla UAs", () => {
    expect(wantsDecoy("/", CURL_UA)).toBe(true);
    expect(wantsDecoy("/", "python-requests/2.31.0")).toBe(true);
    expect(wantsDecoy("/", "Wget/1.21.4")).toBe(true);
    expect(wantsDecoy("/", "Go-http-client/2.0")).toBe(true);
    expect(wantsDecoy("/", "")).toBe(true);
  });

  it("never decoys browser UAs (Mozilla/ present)", () => {
    expect(wantsDecoy("/", CHROME_UA)).toBe(false);
    expect(wantsDecoy("/", "Mozilla/5.0 (Windows NT 10.0; rv:132.0) Gecko/20100101 Firefox/132.0")).toBe(false);
    expect(wantsDecoy("/", "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15")).toBe(false);
  });

  it("never decoys excluded path prefixes", () => {
    for (const prefix of ["/api/", "/auth/", "/wisp/"]) {
      expect(wantsDecoy(`${prefix}anything`, CURL_UA)).toBe(false);
    }
    expect(wantsDecoy("/api/results/foo", CURL_UA)).toBe(false);
    expect(wantsDecoy("/wisp/frame/abc", CURL_UA)).toBe(false);
  });

  it("never decoys asset file extensions other than .html", () => {
    expect(wantsDecoy("/app/assets/whatever.js", CURL_UA)).toBe(false);
    expect(wantsDecoy("/app/styles.css", CURL_UA)).toBe(false);
    expect(wantsDecoy("/res/logo.png", CURL_UA)).toBe(false);
    expect(wantsDecoy("/favicon.svg", CURL_UA)).toBe(false);
  });

  it("decoys .html paths and extension-less paths", () => {
    expect(wantsDecoy("/some-page.html", CURL_UA)).toBe(true);
    expect(wantsDecoy("/some/nested/path", CURL_UA)).toBe(true);
  });

  it("ignores query strings when reading the extension", () => {
    expect(wantsDecoy("/app/assets/app.js?v=123", CURL_UA)).toBe(false);
    expect(wantsDecoy("/page.html?utm=x", CURL_UA)).toBe(true);
  });
});

describe("decoy gate via fastify inject", () => {
  it("serves the decoy to curl even with browser Accept/Accept-Language headers", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/",
      headers: {
        "user-agent": CURL_UA,
        // Browser-identical content negotiation must NOT change the outcome:
        // the gate is UA-only.
        accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "accept-language": "en-US,en;q=0.9",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain(DECOY_MARKER);
    expect(res.body).not.toContain(APP_SHELL_MARKER);
  });

  it("serves the app shell unchanged to a Chrome UA", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/",
      headers: { "user-agent": CHROME_UA },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(APP_SHELL_MARKER);
    expect(res.body).not.toContain(DECOY_MARKER);
  });

  it("serves the API normally to curl (no decoy) on /api/ paths", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/detect",
      headers: { "user-agent": CURL_UA },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(JSON.parse(res.body)).toEqual({ server: true });
    expect(res.body).not.toContain(DECOY_MARKER);
  });

  it("does not decoy asset-extension paths for curl", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/app/assets/whatever.js",
      headers: { "user-agent": CURL_UA },
    });
    // The file does not exist, so the normal static/not-found handling applies
    // (404) — importantly NOT the decoy.
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain(DECOY_MARKER);
  });

  it("does not decoy /auth/ and /wisp/ paths for curl", async () => {
    for (const url of ["/auth/login", "/wisp/frame/abc"]) {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { "user-agent": CURL_UA },
      });
      expect(res.statusCode).not.toBe(200);
      expect(res.body).not.toContain(DECOY_MARKER);
    }
  });

  it("decoys unknown extension-less paths for curl", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/some/deep/unknown/path",
      headers: { "user-agent": CURL_UA },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain(DECOY_MARKER);
  });

  it("answers HEAD with 200 for curl without breaking browsers", async () => {
    const res = await app.inject({
      method: "HEAD",
      url: "/",
      headers: { "user-agent": CURL_UA },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("decoy integration with the real built tree", () => {
  it("installs the hook from the REAL dist/app/decoy/index.html (no fail-open)", async ctx => {
    if (preExistingDecoy === null) {
      ctx.skip(
        "dist/app/decoy/index.html not found — build the project first " +
          "(./node_modules/.bin/vite build); real-asset integration skipped",
      );
    }
    // The shared `app` registered against the STUB. Swap the real built decoy
    // back in and register a FRESH router instance — the decoy asset is read
    // once at registration — to prove the production path + file meet: a
    // curl UA against / must get the REAL decoy content, not the app shell
    // (which would mean the hook failed open).
    fs.writeFileSync(DECOY_FILE, preExistingDecoy);
    const probe = Fastify();
    try {
      await probe.register(router);
      await probe.ready();
      const res = await probe.inject({
        method: "GET",
        url: "/",
        headers: { "user-agent": CURL_UA },
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      // Stable string unique to the real decoy page (the stub has no <h2>s).
      expect(res.body).toContain(REAL_DECOY_MARKER);
      expect(res.body).not.toContain(DECOY_MARKER);
    } finally {
      await probe.close();
      // Restore the stub so the shared `app` and the afterAll semantics
      // (restore pre-existing / delete what we created) stay consistent.
      fs.writeFileSync(DECOY_FILE, STUB_HTML);
    }
  });
});
