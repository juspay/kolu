/**
 * THE CLIENT'S OWN ROOT — what its lazy builds hang from, and what `dispose()`
 * ends.
 *
 * `connectSurfaceMap` is routinely called outside any owner (a module-scope
 * client). It used to capture `getOwner()` — `null` there — and parent every
 * lazy build to it with `runWithOwner(null, …)`, which is REFUSED inside an
 * effect's callback (`PRIMITIVE_IN_EFFECT_CALLBACK`, and the throw halts the
 * reactive system). The first `entry(key)` of a chip lands in exactly that
 * phase. Nothing ended the membership fold or the view it opens either: an
 * explicit `dispose()` left the fold standing and its membership subscription
 * running, for a client nobody holds.
 *
 * Both are the same repair: the client opens a ROOT of its own at
 * construction, builds under it, and ends it in `dispose()`.
 */

import { brandDirectDispatch, type SurfaceDispatch } from "@kolu/surface/link";
import { directDispatch } from "@kolu/surface/links/direct";
import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { Effect, Stream } from "effect";
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { connectSurfaceMap } from "./client";
import {
  A,
  B,
  buildTestMap,
  connected,
  entrySurface,
  type HostKey,
  HostKeySchema,
  identityCodec,
  makeEntry,
  makeRegistry,
  settle,
} from "./mapHarness.testlib";
import { serveSurfaceMap } from "./server";

/** The in-process dispatch with its OPEN STREAMS counted: one up at every
 *  subscribe, one down when that subscription is finalized. The membership
 *  view the fold opens is one of them, so the count is how a test sees what
 *  `dispose()` leaves running. */
function countingDispatch(base: SurfaceDispatch) {
  let open = 0;
  const dispatch = brandDirectDispatch<SurfaceDispatch>({
    unary: base.unary,
    stream: (tag, payload) =>
      Stream.ensuring(
        Stream.unwrap(
          Effect.sync(() => {
            open += 1;
            return base.stream(tag, payload);
          }),
        ),
        Effect.sync(() => {
          open -= 1;
        }),
      ),
  });
  return { dispatch, open: () => open };
}

function connect() {
  const map = buildTestMap({
    key: HostKeySchema,
    entry: entrySurface,
    codec: identityCodec,
  });
  const reg = makeRegistry();
  const served = serveSurfaceMap(map, reg.registry);
  const counted = countingDispatch(directDispatch(served));
  // NO OWNER, as a module-scope client has none.
  const client = connectSurfaceMap(map, counted.dispatch);
  return { client, open: counted.open, ...reg };
}

describe("a map client built with no owner", () => {
  it("builds a per-key client first touched from an effect's callback", async () => {
    expect(
      takeSolidDiagnostics().map(
        (e) => `[${e.severity}] ${e.code} ${e.message}`,
      ),
    ).toEqual([]);
    const { client, addSession } = connect();
    addSession(
      A,
      makeEntry({ awaiting: 1, awaitingIds: ["x"] }).dispatch,
      connected(0),
    );
    addSession(
      B,
      makeEntry({ awaiting: 2, awaitingIds: ["y"] }).dispatch,
      connected(0),
    );
    await settle();

    const reached: string[] = [];
    const [key, setKey] = createSignal<HostKey>(A);
    const dispose = createRoot((disposeRoot) => {
      createEffect(
        key,
        (at) => {
          // THE FIRST TOUCH of this key's client, from the phase a detached
          // build is refused in.
          reached.push(client.entry(at).state().kind);
        },
        { name: "firstEntryFromAnArm" },
      );
      return disposeRoot;
    });
    flush();
    setKey(B);
    flush();
    setKey(A);
    flush();

    expect(reached).toHaveLength(3);
    expect(reached).not.toContain("not-a-member");
    // Only the READING caller's own strict reads — the build itself is not
    // refused, and no throw halted the reactive system.
    expect([
      ...new Set(takeSolidDiagnostics().map((event) => event.code)),
    ]).toEqual(["STRICT_READ_UNTRACKED"]);
    dispose();
    client.dispose();
    await settle();
  });

  it("ends the membership fold and its view on dispose", async () => {
    expect(
      takeSolidDiagnostics().map(
        (e) => `[${e.severity}] ${e.code} ${e.message}`,
      ),
    ).toEqual([]);
    const { client, addSession, open } = connect();
    addSession(
      A,
      makeEntry({ awaiting: 1, awaitingIds: ["x"] }).dispatch,
      connected(0),
    );
    await settle();

    // A membership question opens the fold, which opens the membership view.
    const seen = createRoot((disposeRoot) => {
      const kind = client.entry(A).state().kind;
      disposeRoot();
      return kind;
    });
    expect(seen).not.toBe("not-a-member");
    await settle();
    expect(open()).toBeGreaterThan(0);

    client.dispose();
    await settle();
    expect(open()).toBe(0);
    expect(takeSolidDiagnostics()).toEqual([]);
  });
});
