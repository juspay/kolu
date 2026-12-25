/**
 * `buildInfoServer` — the buildInfo cell's server fragment. The regression
 * surface this test guards: the seed must be a schema-valid `T` *before* an
 * async axis settles (so the first wire snapshot never carries a half-shape),
 * the async patch must fold in and reach subscribers through `connect`, and a
 * rejected async source must surface via `onError` instead of being swallowed.
 *
 * `surfaceAppServer` — the deps bundle a consumer drops into an
 * `implementSurfaces` entry: surface-app is served as a SIBLING surface, not
 * merged into the app surface.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { surfaceProcessId } from "@kolu/surface/identity";
import { implementSurfaces } from "@kolu/surface/server";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSurfaceSocket } from "./connect";
import { socketPair } from "./fakeSocket.testlib";
import { drive } from "./httpDrive.testlib";
import {
  NOTIFICATION_SW_SOURCE,
  STALE_PROCESS_CLOSE_CODE,
  SW_SOURCE,
} from "./index";
import {
  acceptSurfaceSocket,
  buildInfoServer,
  freshStaticLayer,
  gateStaleSocket,
  type GateableSocket,
  heartbeatSweep,
  type HeartbeatableSocket,
  pwaManifestLayer,
  SERVER_TAB_SILENCE_LIMIT_MS,
  type ServableSocket,
  serveSurfaceSocket,
  startWsHeartbeat,
  surfaceAppLayer,
  surfaceAppServer,
} from "./server";
import type { BuildInfo } from "./surface";
import { surfaceAppSurface } from "./surface";

describe("freshStaticLayer — the /sw.js route", () => {
  it("serves the self-destructing retirement worker by default", async () => {
    const res = await drive(
      freshStaticLayer({ root: "/nonexistent" }),
      "/sw.js",
    );
    expect(res.status).toBe(200);
    expect(res.header("content-type")).toContain("text/javascript");
    expect(res.text).toBe(SW_SOURCE);
  });

  it("serves the fetch-less notification worker with serviceWorker: 'notify'", async () => {
    const res = await drive(
      freshStaticLayer({ root: "/nonexistent", serviceWorker: "notify" }),
      "/sw.js",
    );
    expect(res.status).toBe(200);
    expect(res.text).toBe(NOTIFICATION_SW_SOURCE);
  });

  it("serves /sw.js no-cache so the browser's update check always sees a fresh worker", async () => {
    const res = await drive(
      freshStaticLayer({ root: "/nonexistent", serviceWorker: "notify" }),
      "/sw.js",
    );
    expect(res.header("Cache-Control")).toContain("no-cache");
  });
});

describe("freshStaticLayer — precompressed asset negotiation", () => {
  // The immutable hashed assets carry the whole client bundle, so the win is
  // serving their build-time `.br`/`.gz` siblings (no per-request CPU) with the
  // right `Content-Encoding`, the original `Content-Type`, and a `Vary` header —
  // and identity bytes whenever a sibling is missing or the client declines.
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "fresh-static-"));
    mkdirSync(join(root, "assets"));
    writeFileSync(
      join(root, "assets", "app-abc123.js"),
      "console.log('identity')",
    );
    writeFileSync(join(root, "assets", "app-abc123.js.br"), "BROTLI-PAYLOAD");
    writeFileSync(join(root, "assets", "app-abc123.js.zst"), "ZSTD-PAYLOAD");
    writeFileSync(join(root, "assets", "app-abc123.js.gz"), "GZIP-PAYLOAD");
    // An asset with no precompressed sibling — must still serve identity.
    writeFileSync(
      join(root, "assets", "plain-def456.js"),
      "console.log('plain')",
    );
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("serves the .br sibling when the client prefers brotli, keeping the original Content-Type", async () => {
    const res = await drive(
      freshStaticLayer({ root }),
      "/assets/app-abc123.js",
      { "Accept-Encoding": "br, gzip" },
    );
    expect(res.status).toBe(200);
    expect(res.header("Content-Encoding")).toBe("br");
    expect(res.header("Vary")).toContain("Accept-Encoding");
    // The `.br` extension must NOT leak into the type as octet-stream.
    expect(res.header("Content-Type")).toContain("javascript");
    expect(res.text).toBe("BROTLI-PAYLOAD");
  });

  it("serves the .zst sibling to a client that offers only zstd", async () => {
    // The encoding this layer has always been able to serve and that no
    // consumer's build wrote until `buildSurfaceClient` started emitting it —
    // so the negotiation arm itself was never exercised by anything but a test.
    const res = await drive(
      freshStaticLayer({ root }),
      "/assets/app-abc123.js",
      { "Accept-Encoding": "zstd" },
    );
    expect(res.status).toBe(200);
    expect(res.header("Content-Encoding")).toBe("zstd");
    expect(res.header("Content-Type")).toContain("javascript");
    expect(res.text).toBe("ZSTD-PAYLOAD");
  });

  it("prefers brotli over zstd when the client offers both", async () => {
    // Order in `PRECOMPRESSED_ENCODINGS` is the SERVER's preference, and it is
    // walked — not just read for membership.
    const res = await drive(
      freshStaticLayer({ root }),
      "/assets/app-abc123.js",
      { "Accept-Encoding": "zstd, br, gzip" },
    );
    expect(res.header("Content-Encoding")).toBe("br");
    expect(res.text).toBe("BROTLI-PAYLOAD");
  });

  it("falls back to the .gz sibling when the client accepts only gzip", async () => {
    const res = await drive(
      freshStaticLayer({ root }),
      "/assets/app-abc123.js",
      { "Accept-Encoding": "gzip" },
    );
    expect(res.header("Content-Encoding")).toBe("gzip");
    expect(res.text).toBe("GZIP-PAYLOAD");
  });

  it("serves identity bytes when the client offers no matching encoding", async () => {
    const res = await drive(
      freshStaticLayer({ root }),
      "/assets/app-abc123.js",
      { "Accept-Encoding": "identity" },
    );
    expect(res.header("Content-Encoding")).toBeUndefined();
    expect(res.text).toBe("console.log('identity')");
  });

  it("serves identity when no precompressed sibling exists, even if the client accepts br", async () => {
    const res = await drive(
      freshStaticLayer({ root }),
      "/assets/plain-def456.js",
      { "Accept-Encoding": "br, gzip" },
    );
    expect(res.header("Content-Encoding")).toBeUndefined();
    expect(res.text).toBe("console.log('plain')");
  });

  it("never serves a compressed sibling for a ROOT file like the shell, even when one exists and the client accepts br", async () => {
    // A build that (wrongly) emitted an `index.html.br` must not defeat the
    // freshness contract. Negotiation is scoped to `/assets/*`, so a root-level
    // `.br` sibling is never considered: the `no-store` shell always goes out
    // identity, so a returning browser can't be pinned to a stale post-build stamp
    // (kolu#1319). This is the invariant made mechanical inside the module that
    // owns the contract, rather than left to each consumer's build.
    writeFileSync(join(root, "index.html"), "<!doctype html>identity shell");
    writeFileSync(join(root, "index.html.br"), "BROTLI-SHELL");
    const res = await drive(freshStaticLayer({ root }), "/index.html", {
      "Accept-Encoding": "br, gzip",
    });
    expect(res.status).toBe(200);
    expect(res.header("Content-Encoding")).toBeUndefined();
    expect(res.text).toBe("<!doctype html>identity shell");
  });

  it("leaves an already-compressed media type alone, even with a sibling on disk", async () => {
    // The compressible-content-type guard the Hono `serve-static` carried: a
    // `.png` whose build wrongly emitted a `.br` sibling must go out identity, not
    // doubly compressed.
    writeFileSync(join(root, "assets", "logo-abc123.png"), "PNG-BYTES");
    writeFileSync(join(root, "assets", "logo-abc123.png.br"), "BROTLI-PNG");
    const res = await drive(
      freshStaticLayer({ root }),
      "/assets/logo-abc123.png",
      { "Accept-Encoding": "br, gzip" },
    );
    expect(res.header("Content-Encoding")).toBeUndefined();
    expect(res.text).toBe("PNG-BYTES");
  });

  it("throws fail-fast when a caller's assetPrefix would capture the shell (guards the kolu#1319 invariant)", () => {
    // Negotiation's shell-safety is mechanical ONLY while assetPrefix is disjoint
    // from the shell, so a shell-capturing override (`/`) must fail loud where the
    // layer is composed — never silently degrade into serving a compressed shell.
    expect(() => freshStaticLayer({ root, assetPrefix: "/" })).toThrow(
      /kolu#1319|stale/,
    );
  });
});

describe("freshStaticLayer — the freshness contract on the wire", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "fresh-contract-"));
    mkdirSync(join(root, "assets"));
    writeFileSync(join(root, "assets", "app-abc123.js"), "BUNDLE");
    writeFileSync(join(root, "index.html"), "<!doctype html>shell");
    writeFileSync(join(root, "favicon.ico"), "ICO");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("pins a hashed asset immutable for a year", async () => {
    const res = await drive(
      freshStaticLayer({ root }),
      "/assets/app-abc123.js",
    );
    expect(res.status).toBe(200);
    expect(res.header("Cache-Control")).toBe(
      "public, max-age=31536000, immutable",
    );
  });

  it("404s an /assets/* MISS with no-store — never the HTML shell under a .js URL", async () => {
    const res = await drive(freshStaticLayer({ root }), "/assets/gone-999.js");
    expect(res.status).toBe(404);
    expect(res.header("Cache-Control")).toBe("no-store");
    expect(res.text).not.toContain("doctype");
  });

  it("serves the no-store shell for an unmatched app route", async () => {
    const res = await drive(freshStaticLayer({ root }), "/t/abc");
    expect(res.status).toBe(200);
    expect(res.text).toBe("<!doctype html>shell");
    // `cacheControlFor` has no opinion about `/t/abc`, so the shell directive is
    // spelled explicitly — a cacheable shell is the whole bug this package exists
    // to prevent.
    expect(res.header("Cache-Control")).toBe("no-store");
  });

  it("serves the shell for a MISSING file outside the asset prefix (a stray /foo.png)", async () => {
    // Deliberately NOT the "looks like a file ⇒ 404" rule some SPA servers use:
    // outside `/assets/*` an unmatched path is an app route, whatever its
    // extension, and only the hashed-asset prefix 404s.
    const res = await drive(freshStaticLayer({ root }), "/foo.png");
    expect(res.status).toBe(200);
    expect(res.text).toBe("<!doctype html>shell");
    expect(res.header("Cache-Control")).toBe("no-store");
  });

  /**
   * A DEEP LINK IS ANSWERED WITH THE SHELL AT THE ADDRESS ASKED — never a
   * redirect. Effect 4.1's file engine sends a request for a directory at an
   * address without a trailing slash to the same address plus `/`, judged by
   * `originalUrl`; serving the shell as the directory `/` therefore bounced
   * every deep link (`/notes/today` → `/notes/today/`), and a client handed
   * that address draws nothing. These three cases are that defect, from the
   * outside: what a browser sends, and what it must get back.
   */
  const shellAt = async (target: string): Promise<void> => {
    const res = await drive(freshStaticLayer({ root }), target);
    expect(res.status).toBe(200);
    expect(res.text).toBe("<!doctype html>shell");
    expect(res.header("Cache-Control")).toBe("no-store");
    // THE ASSERTION THE DEFECT FAILS: no bounce, whatever the address.
    expect(res.header("location")).toBeUndefined();
  };

  it("answers a deep link with the shell, never a redirect", async () => {
    await shellAt("/t/abc");
  });

  it("... a deep link carrying a query, at the address asked", async () => {
    await shellAt("/t/abc?x=1");
  });

  it("... and an address that names a real DIRECTORY in the app's files", async () => {
    // A directory the app happens to ship no page for is still an app route:
    // the engine has no index, so it cannot answer with a `301` for one.
    mkdirSync(join(root, "fonts"));
    writeFileSync(join(root, "fonts", "display.woff2"), "WOFF2");
    await shellAt("/fonts");
  });

  it("still answers a deep link that already ends in a slash", async () => {
    await shellAt("/t/abc/");
  });

  it("serves index.html for the directory request `/`", async () => {
    const res = await drive(freshStaticLayer({ root }), "/");
    expect(res.status).toBe(200);
    expect(res.text).toBe("<!doctype html>shell");
    expect(res.header("Cache-Control")).toBe("no-store");
  });

  it("leaves a root-level file that is neither shell nor hashed asset unpinned", async () => {
    const res = await drive(freshStaticLayer({ root }), "/favicon.ico");
    expect(res.status).toBe(200);
    expect(res.text).toBe("ICO");
    expect(res.header("Cache-Control")).toBeUndefined();
  });

  it("answers a byte range with 206 + Content-Range", async () => {
    const res = await drive(
      freshStaticLayer({ root }),
      "/assets/app-abc123.js",
      { Range: "bytes=0-2" },
    );
    expect(res.status).toBe(206);
    expect(res.header("Content-Range")).toBe("bytes 0-2/6");
    expect(res.text).toBe("BUN");
  });

  it("never answers 304, even when the client offers the response's own validator", async () => {
    // The Hono `serve-static` this replaced emitted no ETag and answered no 304.
    // The platform's weak validator is mtime+size, which in a Nix store (all
    // mtimes pinned to the epoch) collides across two builds of a same-size shell
    // — a 304 there would replay a stale shell, the kolu#1319 family exactly. So
    // conditional requests are refused outright.
    const first = await drive(freshStaticLayer({ root }), "/index.html");
    const etag = first.header("etag");
    expect(etag).toBeDefined();
    const second = await drive(freshStaticLayer({ root }), "/index.html", {
      "If-None-Match": etag as string,
    });
    expect(second.status).toBe(200);
    expect(second.text).toBe("<!doctype html>shell");
  });
});

describe("pwaManifestLayer — the web app manifest", () => {
  it("serves the spec content-type, with the library's install-friendly defaults", async () => {
    const res = await drive(
      pwaManifestLayer({ name: "Kolu" }),
      "/manifest.webmanifest",
    );
    expect(res.status).toBe(200);
    // `application/json` would be the wrong type for a manifest — browsers want
    // the spec one.
    expect(res.header("Content-Type")).toContain("application/manifest+json");
    expect(JSON.parse(res.text)).toEqual({
      name: "Kolu",
      short_name: "Kolu",
      start_url: "/",
      display: "standalone",
      theme_color: "#0c0c0e",
      background_color: "#0c0c0e",
      icons: [],
    });
  });

  it("passes extra manifest fields straight through (real manifests are richer)", async () => {
    const res = await drive(
      pwaManifestLayer({
        name: "Kolu",
        description: "terminals on a canvas",
        launch_handler: { client_mode: "focus-existing" },
      }),
      "/manifest.webmanifest",
    );
    expect(JSON.parse(res.text)).toMatchObject({
      description: "terminals on a canvas",
      launch_handler: { client_mode: "focus-existing" },
    });
  });

  it("serves at a caller-chosen path", async () => {
    const res = await drive(
      pwaManifestLayer({ name: "Kolu" }, "/app.webmanifest"),
      "/app.webmanifest",
    );
    expect(res.status).toBe(200);
  });
});

describe("surfaceAppLayer — the greenfield composition", () => {
  it("default forwards the retirement worker", async () => {
    const res = await drive(
      surfaceAppLayer({ clientDist: "/nonexistent" }),
      "/sw.js",
    );
    expect(res.text).toBe(SW_SOURCE);
  });

  it("forwards serviceWorker: 'notify' to the notification worker", async () => {
    const res = await drive(
      surfaceAppLayer({
        clientDist: "/nonexistent",
        serviceWorker: "notify",
      }),
      "/sw.js",
    );
    expect(res.text).toBe(NOTIFICATION_SW_SOURCE);
  });

  it("serves the manifest alongside the static routes when one is given", async () => {
    const layer = surfaceAppLayer({
      clientDist: "/nonexistent",
      manifest: { name: "Kolu" },
    });
    expect((await drive(layer, "/manifest.webmanifest")).status).toBe(200);
    expect((await drive(layer, "/sw.js")).text).toBe(SW_SOURCE);
  });
});

interface ExtBuildInfo extends BuildInfo {
  bootId: string;
}

describe("buildInfoServer — sync sources", () => {
  it("stamps the resolved commit when none is in the value", () => {
    const frag = buildInfoServer({ commit: "abc1234" });
    expect(frag.buildInfo.current()).toEqual({ commit: "abc1234" });
  });

  it("a plain value is the seed, with the explicit commit winning", () => {
    const frag = buildInfoServer<ExtBuildInfo>({
      commit: "abc1234",
      buildInfo: { commit: "ignored", bootId: "boot-1" },
    });
    expect(frag.buildInfo.current()).toEqual({
      commit: "abc1234",
      bootId: "boot-1",
    });
  });

  it("connect on a sync source republishes the (deduped) seed", async () => {
    const frag = buildInfoServer({ commit: "abc1234" });
    const set = vi.fn();
    await Effect.runPromise(Effect.scoped(frag.buildInfo.connect({ set })));
    expect(set).toHaveBeenCalledWith({ commit: "abc1234" });
  });
});

describe("buildInfoServer — async sources", () => {
  it("seeds the full schema-valid default before the async axis settles", async () => {
    let resolve!: (v: Partial<ExtBuildInfo>) => void;
    const frag = buildInfoServer<ExtBuildInfo>({
      commit: "abc1234",
      default: { commit: "", bootId: "" },
      buildInfo: () => new Promise<Partial<ExtBuildInfo>>((r) => (resolve = r)),
    });
    // Pre-settle: the snapshot is a full ExtBuildInfo, never missing `bootId`.
    expect(frag.buildInfo.current()).toEqual({ commit: "abc1234", bootId: "" });
    resolve({ bootId: "boot-9" });
    await frag.buildInfo.ready;
    expect(frag.buildInfo.current()).toEqual({
      commit: "abc1234",
      bootId: "boot-9",
    });
  });

  it("connect republishes the folded value AFTER the async source settles", async () => {
    const frag = buildInfoServer<ExtBuildInfo>({
      commit: "abc1234",
      default: { commit: "", bootId: "" },
      buildInfo: async () => ({ bootId: "boot-late" }),
    });
    const set = vi.fn();
    await Effect.runPromise(Effect.scoped(frag.buildInfo.connect({ set })));
    expect(set).toHaveBeenCalledWith({
      commit: "abc1234",
      bootId: "boot-late",
    });
  });

  it("surfaces a rejected async source via onError and keeps the seed", async () => {
    const onError = vi.fn();
    const boom = new Error("link down");
    const frag = buildInfoServer<ExtBuildInfo>({
      commit: "abc1234",
      default: { commit: "", bootId: "" },
      buildInfo: async () => {
        throw boom;
      },
      onError,
    });
    await frag.buildInfo.ready;
    expect(onError).toHaveBeenCalledWith(boom);
    // The skew axis still works; the extra axis stays at its seeded default.
    expect(frag.buildInfo.current()).toEqual({ commit: "abc1234", bootId: "" });
  });
});

describe("buildInfoServer — equals (cell dedup)", () => {
  it("defaults to JSON.stringify identity", () => {
    const frag = buildInfoServer({ commit: "abc1234" });
    expect(frag.buildInfo.equals({ commit: "x" }, { commit: "x" })).toBe(true);
    expect(frag.buildInfo.equals({ commit: "x" }, { commit: "y" })).toBe(false);
  });
});

describe("surfaceAppServer — the implementSurfaces deps bundle", () => {
  it("bundles the buildInfo cell impl, carrying connect", () => {
    const server = surfaceAppServer({ commit: "abc1234" });
    // The buildInfo cell entry carries `.connect` — the surface runtime's
    // cell-dep the core fires automatically (no app-visible connect).
    expect(typeof server.cells.buildInfo.connect).toBe("function");
    expect(server.cells.buildInfo.current()).toEqual({ commit: "abc1234" });
  });

  it("declares NO identity member — the process id is the framework's", async () => {
    // surface-app used to ship an `identity.info` probe (and a `processId` to
    // inject into it), which meant two per-process ids in one server and a gate
    // that only worked if a consumer kept them in step. The reserved
    // `system/identity` answers it now, for every surface, with the id
    // `gateStaleSocket` compares against.
    const runtime = implementSurfaces(
      { surfaceApp: surfaceAppSurface },
      {},
      { surfaceApp: surfaceAppServer({ commit: "abc1234" }) },
    );
    expect(
      runtime.handlers["surface/surfaceApp/identity/info"],
    ).toBeUndefined();
    expect(
      await Effect.runPromise(
        runtime.handlers["surface/surfaceApp/system/identity"]?.(
          undefined,
        ) as Effect.Effect<{ processId: string }>,
      ),
    ).toMatchObject({ processId: surfaceProcessId() });
    await runtime.close();
  });

  it("serves surface-app as a SIBLING surface under its key, fires buildInfo connect", async () => {
    const server = surfaceAppServer({ commit: "abc1234" });
    // Spy on the cell entry's connect to prove the runtime fires it for us.
    const connect = vi.spyOn(server.cells.buildInfo, "connect");
    const runtime = implementSurfaces(
      { surfaceApp: surfaceAppSurface },
      {},
      { surfaceApp: server },
    );

    // The per-key ctx exposes the buildInfo cell carrying the commit.
    expect(runtime.ctx.surfaceApp?.cells.buildInfo?.get()).toEqual({
      commit: "abc1234",
    });

    // The runtime fires the cell-dep connect automatically — no app-visible call.
    await Promise.resolve();
    expect(connect).toHaveBeenCalledTimes(1);

    // The buildInfo cell is BOUND at the sibling-scoped wire tag (the key
    // namespaces the sibling) — the route-set identity D1 asserts, read off the
    // handler record rather than a router walk.
    expect(runtime.handlers["surface/surfaceApp/buildInfo/get"]).toBeDefined();
    await runtime.close();
  });

  it("serves two surfaces whose buildInfo channels don't collide", async () => {
    // A second standalone surface-app sibling (e.g. drishti's admin vs. host)
    // — each gets a key-namespaced `buildInfo:changed` channel, so the two
    // can't collide on the wire. We assert both ctxs wire independently.
    const { ctx, close } = implementSurfaces(
      { a: surfaceAppSurface, b: surfaceAppSurface },
      {},
      {
        a: surfaceAppServer({ commit: "aaa1111" }),
        b: surfaceAppServer({ commit: "bbb2222" }),
      },
    );
    expect(ctx.a?.cells.buildInfo?.get()).toEqual({ commit: "aaa1111" });
    expect(ctx.b?.cells.buildInfo?.get()).toEqual({ commit: "bbb2222" });
    await close();
  });
});

/** A server socket reduced to what the gate touches: the `error` listener we
 *  capture, and the `close(code, reason)` we record. */
function fakeGateable() {
  let errorListener: ((err: Error) => void) | undefined;
  const closes: { code: number; reason?: string }[] = [];
  const ws: GateableSocket = {
    on: (_event, listener) => {
      errorListener = listener;
      return ws;
    },
    close: (code, reason) => {
      closes.push({ code, reason });
    },
  };
  return { ws, closes, fireError: (err: Error) => errorListener?.(err) };
}

const upgradeUrl = (pid?: string) =>
  new URL(`ws://host/rpc/ws${pid === undefined ? "" : `?pid=${pid}`}`);

describe("gateStaleSocket — the WS-upgrade handshake gate", () => {
  it("lets THIS process's id through (returns false, no close)", () => {
    // The live id is not a parameter any more: the gate reads
    // `surfaceProcessId()`, which is exactly what the reserved `system/identity`
    // member answers and therefore exactly what a client echoes. There is no
    // second string for a consumer to get wrong.
    const t = fakeGateable();
    expect(gateStaleSocket(t.ws, upgradeUrl(surfaceProcessId()))).toBe(false);
    expect(t.closes).toEqual([]);
  });

  it("lets the first-ever connect (absent pid) through", () => {
    const t = fakeGateable();
    expect(gateStaleSocket(t.ws, upgradeUrl())).toBe(false);
    expect(t.closes).toEqual([]);
  });

  it("rejects a stale tab: closes with STALE_PROCESS_CLOSE_CODE and returns true", () => {
    const t = fakeGateable();
    const onReject = vi.fn();
    expect(gateStaleSocket(t.ws, upgradeUrl("dead-0"), { onReject })).toBe(
      true,
    );
    expect(t.closes).toEqual([
      { code: STALE_PROCESS_CLOSE_CODE, reason: "stale server process" },
    ]);
    // onReject sees the non-null claimed id it rejected.
    expect(onReject).toHaveBeenCalledWith("dead-0");
  });

  it("installs the error listener BEFORE deciding — even on the reject path", () => {
    const t = fakeGateable();
    const onError = vi.fn();
    // A stale socket that errors after we close it must not crash the process:
    // the listener is wired before the close/return.
    gateStaleSocket(t.ws, upgradeUrl("dead-0"), { onError });
    t.fireError(new Error("post-close peer error"));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "post-close peer error" }),
    );
  });

  it("installs a LOUD (console.error) error listener by default (no onError)", () => {
    const t = fakeGateable();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    gateStaleSocket(t.ws, upgradeUrl(surfaceProcessId()));
    // The default listener exists, doesn't throw (an unhandled `error` would
    // otherwise be fatal), AND logs loudly rather than swallowing — an accepted
    // socket's transport error must not vanish silently.
    expect(() => t.fireError(new Error("boom"))).not.toThrow();
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining("gateStaleSocket"),
      expect.objectContaining({ message: "boom" }),
    );
    spy.mockRestore();
  });
});

/** A server socket reduced to what the heartbeat touches: `readyState`/`OPEN`,
 *  `ping`/`terminate` spies, and an `on("pong" | "message")` registrar whose
 *  handlers `pong()` and `message()` fire (a client answering, or sending
 *  anything at all). The structural `HeartbeatableSocket`, so these tests never
 *  depend on `ws`. */
function fakeServerSocket(readyState = 1) {
  const handlers: Record<string, Array<() => void>> = { pong: [], message: [] };
  return {
    readyState,
    OPEN: 1,
    ping: vi.fn(),
    terminate: vi.fn(),
    on: vi.fn((event: "pong" | "message", cb: () => void) => {
      handlers[event]?.push(cb);
    }),
    pong: () => {
      for (const h of handlers.pong ?? []) h();
    },
    message: () => {
      for (const h of handlers.message ?? []) h();
    },
  } satisfies HeartbeatableSocket & { pong: () => void; message: () => void };
}

type FakeServerSocket = ReturnType<typeof fakeServerSocket>;
const fakeServer = (...clients: FakeServerSocket[]) => ({
  clients: new Set<HeartbeatableSocket>(clients),
});

/** The sweep's two seams, held by the test: a monotonic clock it sets by hand,
 *  and the "after the reads already waiting" turn, which runs only when the
 *  test says so. */
function sweepDeps(startMs = 0) {
  let monoMs = startMs;
  const waiting: Array<() => void> = [];
  return {
    deps: {
      mono: () => monoMs,
      afterPendingReads: (fn: () => void) => {
        waiting.push(fn);
      },
    },
    at: (ms: number) => {
      monoMs = ms;
    },
    /** Run the deferred verdicts, as the event loop would after its reads. */
    reads: () => {
      for (const fn of waiting.splice(0)) fn();
    },
  };
}

describe("heartbeatSweep — the server judges a tab on what it has received", () => {
  it("pings every open socket, and terminates none heard from inside the limit", () => {
    const t = sweepDeps(10_000);
    const ws = fakeServerSocket();
    const lastHeard = new WeakMap<HeartbeatableSocket, number>([[ws, 0]]);
    heartbeatSweep([ws], lastHeard, { deps: t.deps });
    t.reads();
    expect(ws.ping).toHaveBeenCalledTimes(1);
    expect(ws.terminate).not.toHaveBeenCalled();
  });

  it("terminates a socket silent past the limit, after the reads already waiting, and reports it after", () => {
    const t = sweepDeps(SERVER_TAB_SILENCE_LIMIT_MS + 1);
    const ws = fakeServerSocket();
    const lastHeard = new WeakMap<HeartbeatableSocket, number>([[ws, 0]]);
    const terminatedWhenReported: boolean[] = [];
    heartbeatSweep([ws], lastHeard, {
      deps: t.deps,
      onReaped: () =>
        terminatedWhenReported.push(ws.terminate.mock.calls.length === 1),
    });
    // Not in the timer's own turn: the answer may be here and unread.
    expect(ws.terminate).not.toHaveBeenCalled();
    t.reads();
    expect(ws.terminate).toHaveBeenCalledTimes(1);
    expect(terminatedWhenReported).toEqual([true]);
  });

  it("S4: read before judging — a pong that lands after the sweep and before the pending reads saves the socket", () => {
    const t = sweepDeps(SERVER_TAB_SILENCE_LIMIT_MS + 1);
    const ws = fakeServerSocket();
    const lastHeard = new WeakMap<HeartbeatableSocket, number>([[ws, 0]]);
    const onReaped = vi.fn();
    heartbeatSweep([ws], lastHeard, { deps: t.deps, onReaped });
    // The pong that was waiting to be read is read now.
    lastHeard.set(ws, SERVER_TAB_SILENCE_LIMIT_MS + 1);
    t.reads();
    expect(ws.terminate).not.toHaveBeenCalled();
    expect(onReaped).not.toHaveBeenCalled();
  });

  it("S5: a suspect that closes before the verdict is neither terminated nor reported", () => {
    const t = sweepDeps(SERVER_TAB_SILENCE_LIMIT_MS + 1);
    const ws = fakeServerSocket();
    const lastHeard = new WeakMap<HeartbeatableSocket, number>([[ws, 0]]);
    const onReaped = vi.fn();
    heartbeatSweep([ws], lastHeard, { deps: t.deps, onReaped });
    ws.readyState = 3; // CLOSED: the tab went away on its own
    t.reads();
    expect(ws.terminate).not.toHaveBeenCalled();
    expect(onReaped).not.toHaveBeenCalled();
  });

  it("skips a socket that is not OPEN (a gate-closed stale tab mid-close)", () => {
    const t = sweepDeps(SERVER_TAB_SILENCE_LIMIT_MS + 1);
    const ws = fakeServerSocket(0);
    heartbeatSweep([ws], new WeakMap(), { deps: t.deps });
    t.reads();
    expect(ws.terminate).not.toHaveBeenCalled();
    expect(ws.ping).not.toHaveBeenCalled();
  });

  it("a reporter that throws stops nothing: every silent socket is still terminated, and the throw is logged", () => {
    const t = sweepDeps(SERVER_TAB_SILENCE_LIMIT_MS + 1);
    const first = fakeServerSocket();
    const second = fakeServerSocket();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      let calls = 0;
      heartbeatSweep([first, second], new WeakMap(), {
        deps: t.deps,
        onReaped: () => {
          calls += 1;
          if (calls === 1) throw new Error("the app's reporter broke");
        },
      });
      t.reads();
      expect(first.terminate).toHaveBeenCalledTimes(1);
      expect(second.terminate).toHaveBeenCalledTimes(1);
      expect(calls).toBe(2);
      expect(logged).toHaveBeenCalledTimes(1);
    } finally {
      logged.mockRestore();
    }
  });
});

describe("startWsHeartbeat — the interval-driven sweep (pretend clock)", () => {
  // Both clocks move: the sweep reads `performance.now` for silence, and the
  // interval and the "after pending reads" turn ride the faked timers.
  beforeEach(() =>
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "setImmediate",
        "clearImmediate",
        "Date",
        "performance",
      ],
    }),
  );
  afterEach(() => vi.useRealTimers());

  it("S1: one missed ping does not drop a living tab", () => {
    const ws = fakeServerSocket();
    const { register, stop } = startWsHeartbeat(fakeServer(ws));
    register(ws);
    vi.advanceTimersByTime(30_000); // pinged; no pong
    expect(ws.ping).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000); // 60s: the old rule cut it here
    expect(ws.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    ws.pong(); // 61s: it answers after all
    // Five more minutes, every ping answered.
    for (let walked = 0; walked < 300_000; walked += 30_000) {
      vi.advanceTimersByTime(30_000);
      ws.pong();
    }
    expect(ws.terminate).not.toHaveBeenCalled();
    stop();
  });

  it("S2: anything received counts — a tab that never pongs but keeps sending is never dropped", () => {
    const ws = fakeServerSocket();
    const { register, stop } = startWsHeartbeat(fakeServer(ws));
    register(ws);
    for (let walked = 0; walked < 300_000; walked += 5_000) {
      vi.advanceTimersByTime(5_000);
      ws.message();
    }
    expect(ws.terminate).not.toHaveBeenCalled();
    stop();
  });

  it("S3: a tab that says nothing is let go at the first sweep past the limit, and reported once, after", () => {
    const ws = fakeServerSocket();
    const reaped: boolean[] = [];
    const { register, stop } = startWsHeartbeat(fakeServer(ws), {
      onReaped: () => reaped.push(ws.terminate.mock.calls.length === 1),
    });
    register(ws);
    vi.advanceTimersByTime(60_000);
    expect(ws.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(35_000); // by 95s
    expect(ws.terminate).toHaveBeenCalledTimes(1);
    expect(reaped).toEqual([true]);
    stop();
  });

  it("S4: read before judging, through the real seam — a pong that lands between the sweep and its verdict saves the tab", () => {
    const ws = fakeServerSocket();
    const onReaped = vi.fn();
    const { register, stop } = startWsHeartbeat(fakeServer(ws), { onReaped });
    register(ws);
    // One timer at a time: the sweeps at 30 s and 60 s (inside the limit), then
    // the one at 90 s, past it.
    vi.advanceTimersToNextTimer();
    vi.advanceTimersToNextTimer();
    vi.advanceTimersToNextTimer();
    expect(ws.ping).toHaveBeenCalledTimes(3);
    // The pong that was waiting to be read is read now — after the sweep, before
    // the verdict.
    ws.pong();
    vi.advanceTimersToNextTimer(); // the verdict, after the reads already waiting
    expect(ws.terminate).not.toHaveBeenCalled();
    expect(onReaped).not.toHaveBeenCalled();
    stop();
  });

  it("stop() halts the sweeps", () => {
    const ws = fakeServerSocket();
    const { register, stop } = startWsHeartbeat(fakeServer(ws));
    register(ws);
    stop();
    vi.advanceTimersByTime(200_000);
    expect(ws.ping).not.toHaveBeenCalled();
  });
});

/** A socket that is BOTH gateable (stale-tab) AND heartbeatable (reaper) — what
 *  `acceptSurfaceSocket.accept` receives. Tracks closes + ping/terminate, and a
 *  combined `on(event)` for `"error"`, `"pong"` and `"message"`. */
function fakeAcceptable(readyState = 1) {
  const pongHandlers: Array<() => void> = [];
  const closes: { code: number; reason?: string }[] = [];
  const ws = {
    readyState,
    OPEN: 1,
    ping: vi.fn(),
    terminate: vi.fn(),
    close: vi.fn((code: number, reason?: string) => {
      closes.push({ code, reason });
    }),
    on: vi.fn((event: string, cb: () => void) => {
      if (event === "pong") pongHandlers.push(cb);
      return ws;
    }),
  };
  return {
    ws: ws as unknown as GateableSocket & HeartbeatableSocket,
    closes,
    ping: ws.ping,
    terminate: ws.terminate,
    pong: () => {
      for (const h of pongHandlers) h();
    },
  };
}

describe("acceptSurfaceSocket — the gate→enrol→dispatch acceptance seam", () => {
  // The reaper reads silence off `performance.now` and judges in the turn after
  // pending reads (`setImmediate`), so both move with the pretend clock.
  beforeEach(() =>
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "setImmediate",
        "clearImmediate",
        "Date",
        "performance",
      ],
    }),
  );
  afterEach(() => vi.useRealTimers());

  it("enrols EVERY accepted socket in the reaper — a socket can't be dispatched un-enrolled", () => {
    const t = fakeAcceptable();
    const acceptor = acceptSurfaceSocket({
      server: { clients: new Set([t.ws]) },
    });
    const onAccepted = vi.fn();
    acceptor.accept(t.ws, upgradeUrl(surfaceProcessId()), onAccepted);
    // Dispatch ran (matching pid)...
    expect(onAccepted).toHaveBeenCalledTimes(1);
    // ...AND the socket was enrolled: the first sweep PINGS it (it's alive)
    // rather than terminating it — proof the accept path can't skip `register`.
    vi.advanceTimersByTime(30_000);
    vi.advanceTimersByTime(1); // the verdict, after the reads already waiting
    expect(t.ping).toHaveBeenCalledTimes(1);
    expect(t.terminate).not.toHaveBeenCalled();
    acceptor.stop();
  });

  it("reports a reaped socket with the upgrade URL it was accepted on", () => {
    const t = fakeAcceptable();
    const reaped: { ws: unknown; url: URL }[] = [];
    const acceptor = acceptSurfaceSocket({
      server: { clients: new Set([t.ws]) },
      onReaped: (ws, url) => reaped.push({ ws, url }),
    });
    const url = upgradeUrl(surfaceProcessId());
    acceptor.accept(t.ws, url, () => {});
    vi.advanceTimersByTime(60_000); // two sweeps, both pinged: inside the limit
    expect(reaped).toEqual([]);
    vi.advanceTimersByTime(30_000); // the first sweep past it: a suspect
    vi.advanceTimersByTime(1); // the verdict, after the reads already waiting
    expect(t.terminate).toHaveBeenCalledTimes(1);
    expect(reaped).toEqual([{ ws: t.ws, url }]);
    acceptor.stop();
  });

  it("closes a stale tab and NEVER dispatches or enrols it", () => {
    const t = fakeAcceptable();
    const acceptor = acceptSurfaceSocket({
      server: { clients: new Set([t.ws]) },
    });
    const onAccepted = vi.fn();
    // pid `dead-0` ≠ live `live-1` ⇒ stale.
    acceptor.accept(t.ws, upgradeUrl("dead-0"), onAccepted);
    expect(onAccepted).not.toHaveBeenCalled();
    expect(t.closes).toEqual([
      { code: STALE_PROCESS_CLOSE_CODE, reason: "stale server process" },
    ]);
    // Never enrolled, so the reaper terminates it on the first sweep (it's a
    // closing zombie, not a live client).
    vi.advanceTimersByTime(30_000);
    vi.advanceTimersByTime(1); // the verdict, after the reads already waiting
    expect(t.terminate).toHaveBeenCalledTimes(1);
    expect(t.ping).not.toHaveBeenCalled();
    acceptor.stop();
  });

  it("stop() halts the owned heartbeat", () => {
    const t = fakeAcceptable();
    const acceptor = acceptSurfaceSocket({
      server: { clients: new Set([t.ws]) },
    });
    acceptor.accept(t.ws, upgradeUrl(surfaceProcessId()), () => {});
    acceptor.stop();
    vi.advanceTimersByTime(120_000);
    expect(t.ping).not.toHaveBeenCalled();
    expect(t.terminate).not.toHaveBeenCalled();
  });
});

/**
 * The RPC serving seam (PLAN D5 / review #6): `serveSurfaceSocket` is the
 * DISPATCH step of `acceptSurfaceSocket`'s gate → enrol → dispatch order, so a
 * consumer's `onAccepted` closure calls it and the ordering law is unchanged.
 *
 * These drive a REAL round trip: a real `implementSurfaces` runtime on one end, a
 * real `websocketLink` (through `createSurfaceSocket`) on the other, real ndjson
 * frames, over a paired in-memory socket. Nothing about the wire is stubbed — only
 * the socket implementation, which is what lets this run with no `ws` dependency
 * and no listening port.
 */
describe("serveSurfaceSocket — the RPC serving seam", () => {
  /** A served surface-app runtime plus a client dialled into it over one paired
   *  in-memory connection. */
  async function connected() {
    const runtime = implementSurfaces(
      { surfaceApp: surfaceAppSurface },
      {},
      { surfaceApp: surfaceAppServer({ commit: "abc1234" }) },
    );
    const pair = socketPair();
    const serving = serveSurfaceSocket({
      group: runtime.group,
      handlers: runtime.handlers,
      socket: pair.server as unknown as ServableSocket,
    });
    const socket = await createSurfaceSocket({
      group: runtime.group,
      url: "ws://test/rpc/ws",
      siblingKey: "surfaceApp",
      retired: () => {},
      connect: () => pair.client as unknown as WebSocket,
    });
    return {
      runtime,
      serving,
      link: socket.link,
      pair,
      teardown: async () => {
        await socket.dispose();
        serving.close();
        await serving.done;
        await runtime.close();
      },
    };
  }

  it("answers a real RPC call over the wire it was handed", async () => {
    const c = await connected();
    const out = await Effect.runPromise(
      c.link.dispatch.unary("surface/surfaceApp/system/identity", {}),
    );
    expect(out).toMatchObject({ processId: surfaceProcessId() });
    await c.teardown();
  });

  it("FEEDS ITS OWN `pid` echo: the second dial carries the id nobody wired", async () => {
    // The whole defect this seam closes. No app code observes an identity here —
    // no lifecycle, no `onProcessId`, nothing but `createSurfaceSocket` — and the
    // re-dial still presents the server's own `processId`, which is exactly what
    // `gateStaleSocket` compares against. Before this, an app that kept only its
    // client (olai#61) re-dialled with no `pid` at all, so the server's gate could
    // not reject anything and the wire's `retired` state was unreachable.
    const runtime = implementSurfaces(
      { surfaceApp: surfaceAppSurface },
      {},
      { surfaceApp: surfaceAppServer({ commit: "c" }) },
    );
    const first = socketPair();
    const dialled: string[] = [];
    let next = first.client;
    const serving = serveSurfaceSocket({
      group: runtime.group,
      handlers: runtime.handlers,
      socket: first.server as unknown as ServableSocket,
    });
    const socket = await createSurfaceSocket({
      group: runtime.group,
      url: "ws://test/rpc/ws",
      siblingKey: "surfaceApp",
      retired: () => {},
      connect: (url) => {
        dialled.push(url);
        return next as unknown as WebSocket;
      },
    });
    // The first dial can carry no id — nothing has been observed yet.
    await expect.poll(() => dialled.length).toBe(1);
    expect(dialled[0]).toBe("ws://test/rpc/ws");

    // Drop the connection; the link re-dials, re-evaluating its URL thunk.
    next = socketPair().client;
    first.client.close(1006, "abnormal closure");
    await expect
      .poll(() => dialled.length, { timeout: 3_000 })
      .toBeGreaterThanOrEqual(2);
    const redial = dialled[1];
    if (redial === undefined) throw new Error("no re-dial");
    expect(redial).toBe(
      `ws://test/rpc/ws?pid=${encodeURIComponent(surfaceProcessId())}`,
    );

    // …and that is precisely the claim the gate accepts, because both sides read
    // the SAME `surfaceProcessId()`.
    const gate = fakeGateable();
    expect(gateStaleSocket(gate.ws, new URL(redial))).toBe(false);
    expect(gate.closes).toEqual([]);

    await socket.dispose();
    serving.close();
    await serving.done;
    await runtime.close();
  });

  it("answers a request that arrived BEFORE the RPC server attached its listener", async () => {
    // `ws` starts emitting the moment the upgrade completes, while Effect's
    // socket attaches its `message` listener inside an Effect run — so without
    // the buffering view a client that sends in the same tick as the accept (every
    // reconnecting client does: the link re-issues its subscriptions on open)
    // would have that frame dropped and hang forever with no error anywhere.
    const runtime = implementSurfaces(
      { surfaceApp: surfaceAppSurface },
      {},
      { surfaceApp: surfaceAppServer({ commit: "c" }) },
    );
    const pair = socketPair();
    const serving = serveSurfaceSocket({
      group: runtime.group,
      handlers: runtime.handlers,
      socket: pair.server as unknown as ServableSocket,
    });
    // A hand-rolled request frame, delivered SYNCHRONOUSLY after `serveSurfaceSocket`
    // returned — i.e. before any Effect fiber has run.
    const replies: string[] = [];
    pair.client.addEventListener("message", (event) => {
      replies.push(String((event as Event & { data: unknown }).data));
    });
    pair.server.receive(
      `${JSON.stringify({
        _tag: "Request",
        id: 1,
        tag: "surface/surfaceApp/system/identity",
        payload: {},
        headers: [],
      })}\n`,
    );
    await expect
      .poll(() => replies.join(""), { timeout: 3_000 })
      .toContain(surfaceProcessId());
    serving.close();
    await serving.done;
    await runtime.close();
  });

  it("keeps the gate → enrol → dispatch order: a stale tab is never served", async () => {
    // The seam is called from `onAccepted`, so a gate rejection means it never
    // runs — the kolu#1231 protection, restated on the new dispatch.
    const runtime = implementSurfaces(
      { surfaceApp: surfaceAppSurface },
      {},
      { surfaceApp: surfaceAppServer({ commit: "c" }) },
    );
    const pair = socketPair();
    const gateable = {
      readyState: 1,
      OPEN: 1,
      ping: vi.fn(),
      terminate: vi.fn(),
      close: vi.fn(),
      on: vi.fn(),
    };
    const acceptor = acceptSurfaceSocket({
      server: { clients: new Set<HeartbeatableSocket>() },
    });
    let served = 0;
    acceptor.accept(
      gateable as unknown as GateableSocket & HeartbeatableSocket,
      new URL("ws://host/rpc/ws?pid=dead-0"),
      () => {
        served += 1;
        serveSurfaceSocket({
          group: runtime.group,
          handlers: runtime.handlers,
          socket: pair.server as unknown as ServableSocket,
        });
      },
    );
    expect(served).toBe(0);
    expect(gateable.close).toHaveBeenCalledWith(
      STALE_PROCESS_CLOSE_CODE,
      "stale server process",
    );
    acceptor.stop();
    await runtime.close();
  });

  it("settles `done` when the peer hangs up (so a host can log the disconnect)", async () => {
    const c = await connected();
    // The client going away must end the serve — otherwise the connection's
    // subscriptions would outlive it, which is exactly the server-side zombie the
    // reaper exists to kill.
    c.pair.client.close(1006, "peer vanished");
    await expect(c.serving.done).resolves.toBeUndefined();
    await c.link.dispose();
    await c.runtime.close();
  });

  it("`close()` is idempotent and settles `done` once", async () => {
    const c = await connected();
    c.serving.close();
    c.serving.close();
    await expect(c.serving.done).resolves.toBeUndefined();
    await c.link.dispose();
    await c.runtime.close();
  });

  it("releases the scope when the transport REFUSES the close frame", async () => {
    // The last-ditch arm. `checkCloseFrame` already says the frame is one this
    // seam sends, but the TRANSPORT can still refuse it (ws throws only after
    // marking the socket CLOSING) — and if that throw skipped the scope release,
    // `done` would never settle and the listener's drain would hang forever on
    // this connection. So the send is guarded, the socket is terminated instead,
    // and the fault still reaches `done`, which the serving site reports.
    const runtime = implementSurfaces(
      { surfaceApp: surfaceAppSurface },
      {},
      { surfaceApp: surfaceAppServer({ commit: "c" }) },
    );
    const pair = socketPair();
    const acquired: string[] = [];
    const released: string[] = [];
    const terminate = vi.fn();
    // The app's FRAME is refused; the codeless close the socket's own release
    // makes is passed through, so this isolates the frame send from the release.
    const refusing = {
      get readyState() {
        return pair.server.readyState;
      },
      addEventListener: (
        type: string,
        listener: (event: Event) => void,
        options?: { once?: boolean },
      ) => pair.server.addEventListener(type, listener, options),
      removeEventListener: (type: string, listener: (event: Event) => void) =>
        pair.server.removeEventListener(type, listener),
      send: (data: string | Uint8Array) => pair.server.send(data),
      close: (code?: number, reason?: string) => {
        if (code !== undefined || reason !== undefined) {
          throw new TypeError("the transport refused the close frame");
        }
        pair.server.close();
      },
      terminate,
    };
    const serving = serveSurfaceSocket({
      group: runtime.group,
      handlers: runtime.handlers,
      socket: refusing as unknown as ServableSocket,
      services: Layer.effectDiscard(
        Effect.acquireRelease(
          Effect.sync(() => {
            acquired.push("acquired");
          }),
          () =>
            Effect.sync(() => {
              released.push("released");
            }),
        ),
      ),
    });
    // The serving stack — and so the layer — is up before the close is asked for.
    await expect.poll(() => acquired.length).toBe(1);

    serving.close(4401, "session ended");

    // The refusal is surfaced, not swallowed…
    await expect(serving.done).rejects.toThrow(
      "the transport refused the close frame",
    );
    // …the socket was dropped the other way…
    expect(terminate).toHaveBeenCalledTimes(1);
    // …and the release ran anyway. This is the hang the guard prevents.
    expect(released).toEqual(["released"]);
    await runtime.close();
  });

  it("releases the scope even when the fallback terminate ALSO throws", async () => {
    // `exit` sharpens to a second arm: `terminate` is the last chance to drop a
    // socket whose frame was refused, and a transport already gone can throw from
    // there too. The release is what `done` and the listener's drain wait on, so
    // neither throw may reach it — and the FIRST failure is the one reported.
    const runtime = implementSurfaces(
      { surfaceApp: surfaceAppSurface },
      {},
      { surfaceApp: surfaceAppServer({ commit: "c" }) },
    );
    const pair = socketPair();
    const acquired: string[] = [];
    const released: string[] = [];
    const refusing = {
      get readyState() {
        return pair.server.readyState;
      },
      addEventListener: (
        type: string,
        listener: (event: Event) => void,
        options?: { once?: boolean },
      ) => pair.server.addEventListener(type, listener, options),
      removeEventListener: (type: string, listener: (event: Event) => void) =>
        pair.server.removeEventListener(type, listener),
      send: (data: string | Uint8Array) => pair.server.send(data),
      close: (code?: number, reason?: string) => {
        if (code !== undefined || reason !== undefined) {
          throw new TypeError("the transport refused the close frame");
        }
        pair.server.close();
      },
      terminate: () => {
        throw new TypeError("the transport refused to terminate");
      },
    };
    const serving = serveSurfaceSocket({
      group: runtime.group,
      handlers: runtime.handlers,
      socket: refusing as unknown as ServableSocket,
      services: Layer.effectDiscard(
        Effect.acquireRelease(
          Effect.sync(() => {
            acquired.push("acquired");
          }),
          () =>
            Effect.sync(() => {
              released.push("released");
            }),
        ),
      ),
    });
    await expect.poll(() => acquired.length).toBe(1);

    serving.close(4401, "session ended");

    // The frame's refusal is reported, not the fallback's — and the release ran.
    await expect(serving.done).rejects.toThrow(
      "the transport refused the close frame",
    );
    expect(released).toEqual(["released"]);
    await runtime.close();
  });

  it("serves each socket its OWN RpcServer — one peer's teardown leaves the other answering", async () => {
    const runtime = implementSurfaces(
      { surfaceApp: surfaceAppSurface },
      {},
      { surfaceApp: surfaceAppServer({ commit: "c" }) },
    );
    const first = socketPair();
    const second = socketPair();
    const servingA = serveSurfaceSocket({
      group: runtime.group,
      handlers: runtime.handlers,
      socket: first.server as unknown as ServableSocket,
    });
    const servingB = serveSurfaceSocket({
      group: runtime.group,
      handlers: runtime.handlers,
      socket: second.server as unknown as ServableSocket,
    });
    const linkA = (
      await createSurfaceSocket({
        group: runtime.group,
        url: "ws://test/rpc/ws",
        retired: () => {},
        connect: () => first.client as unknown as WebSocket,
      })
    ).link;
    const linkB = (
      await createSurfaceSocket({
        group: runtime.group,
        url: "ws://test/rpc/ws",
        retired: () => {},
        connect: () => second.client as unknown as WebSocket,
      })
    ).link;

    servingA.close();
    await servingA.done;
    // B is untouched by A's teardown.
    expect(
      await Effect.runPromise(
        linkB.dispatch.unary("surface/surfaceApp/system/identity", {}),
      ),
    ).toMatchObject({ processId: surfaceProcessId() });

    await linkA.dispose();
    await linkB.dispose();
    servingB.close();
    await servingB.done;
    await runtime.close();
  });
});
