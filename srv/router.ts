import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import path from "path";
import fs from "fs";
import fastifyStatic from "@fastify/static";
import { APIRouter } from "./api/index";
import { createBuildConfig, resolveSeed } from "./vite/build-config";

// The runtime cover identity MUST use the same DDX_BUILD_SEED that Vite used
// at build time. If DDX_BUILD_SEED differs (or is unset while the built assets
// were produced with a specific seed), the Server header advertised here will
// name a different provider than the identity baked into index.html and the
// chunk names — an obvious tell. Ops runbook: export DDX_BUILD_SEED for both
// `bun run build` and the Fastify process.
const __config = createBuildConfig(resolveSeed());

const COVER_SERVER_HEADERS: Record<string, string> = {
  firebase: "Google Frontend",
  aws: "AmazonS3",
  azure: "Microsoft-IIS/10.0",
  cloudflare: "cloudflare",
  gcp: "Google Frontend",
};
const __coverServer = COVER_SERVER_HEADERS[__config.cover.provider] ?? "nginx";

const __dirname = process.cwd();

const frontendPath = path.join(__dirname, "dist");

// --- UA-gated educational decoy -------------------------------------------
//
// Non-browser agents (curl, scanners, text-only classifiers — anything whose
// User-Agent does not contain "Mozilla/") are served a harmless educational
// page instead of the app. Real browsers (UA contains "Mozilla/") are served
// the app completely unchanged. The gate is User-Agent-based ONLY: Accept and
// Accept-Language headers are deliberately ignored (content negotiation
// fingerprints are easy for a scanner to fake, so they must not be trusted
// to distinguish the two audiences).

/** Path prefixes that are never decoyed (real API/infra surface). */
const DECOY_EXCLUDED_PREFIXES = ["/api/", "/auth/", "/wisp/"];

/**
 * Pure decision helper: should this request receive the decoy?
 *
 * - GET/HEAD only (enforced by the hook, not here — this judges URL + UA).
 * - UA containing "Mozilla/" is a real browser → never decoy.
 * - /api/, /auth/, /wisp/ prefixes → never decoy.
 * - Any path with a file extension other than .html is an asset → never decoy.
 */
function wantsDecoy(url: string, userAgent: string | undefined): boolean {
  if (userAgent && userAgent.includes("Mozilla/")) return false;

  const pathname = url.split("?", 1)[0].split("#", 1)[0];
  for (const prefix of DECOY_EXCLUDED_PREFIXES) {
    if (pathname.startsWith(prefix)) return false;
  }

  const ext = path.extname(pathname);
  if (ext !== "" && ext !== ".html") return false;

  return true;
}

async function router(fastify: FastifyInstance) {
  // Read the decoy asset ONCE at registration. If it is missing (e.g. a stale
  // build), log a warning once and serve normally — never throw.
  //
  // Path note: Vite copies public/decoy/ into dist/decoy/, but the
  // ddx-colocate-app build plugin then moves every non-reserved dist-root
  // entry under dist/app/ — so the shipped file is dist/app/decoy/index.html
  // (the app is fully self-contained under dist/app/, same as the shell).
  const decoyPath = path.join(frontendPath, "app", "decoy", "index.html");
  let decoyHtml: Buffer | null = null;
  try {
    decoyHtml = fs.readFileSync(decoyPath);
  } catch {
    console.warn(
      `[router] decoy asset not found at ${decoyPath} — UA decoy gate disabled, serving normally`,
    );
  }

  if (decoyHtml !== null) {
    // Registered BEFORE the static handlers so it visibly preempts them.
    // (onRequest hooks run before route handlers regardless, but keeping it
    // at the top makes the precedence obvious.)
    fastify.addHook("onRequest", async (request, reply) => {
      if (request.method !== "GET" && request.method !== "HEAD") return;
      const userAgent = request.headers["user-agent"] as string | undefined;
      if (!wantsDecoy(request.url, userAgent)) return;
      return reply
        .status(200)
        .type("text/html; charset=utf-8")
        .send(decoyHtml);
    });
  }

  // The app is now fully self-contained under dist/app/ (assets co-located by
  // the ddx-colocate-app build plugin), so it serves with NO path delegation:
  // dist/app/ at /app/, and the landing at /. This works identically on a plain
  // static host and when ripped+hosted by the bootstrap SW.
  await fastify.register(fastifyStatic, {
    root: path.join(frontendPath, "app"),
    prefix: "/app/",
    index: ["index.html"],
    decorateReply: true,
    setHeaders: (res, filePath) => {
      res.setHeader("Server", __coverServer);
      if (filePath.endsWith(".ttf") || filePath.endsWith(".woff2")) {
        res.setHeader("Cache-Control", "no-store");
      }
      if (filePath.endsWith(".json")) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      }
    },
  });

  // Root registration: serves landing.html at / plus the shared res/ favicon.
  await fastify.register(fastifyStatic, {
    root: frontendPath,
    prefix: "/",
    index: ["landing.html"],
    decorateReply: false,
    setHeaders: (res) => {
      res.setHeader("Server", __coverServer);
    },
  });

  // NOTE: `/app` and `/app/` are handled STATICALLY by the shell HTML itself
  // (an inline `<base>` computed from location.pathname), so we do NOT add a
  // server-side redirect here — that would only help Fastify and would not
  // benefit plain static hosts or the SW-bootstrap. See `srv/vite/base-shim.ts`
  // for the injected script.

  await APIRouter(fastify);

  fastify.setNotFoundHandler(
    async (request: FastifyRequest, reply: FastifyReply) => {
      return reply
        .status(404)
        .sendFile(
          "error/index.html",
          path.join(__dirname, "dist/app/internal"),
        );
    },
  );
}

export { router, wantsDecoy };
export default router;
