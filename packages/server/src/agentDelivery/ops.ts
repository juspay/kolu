/**
 * The real {@link DeliveryOps}. Which package: one HTTPS GET of upstream's
 * content-addressed index per system (`@kolu/surface-remote`'s
 * `readPublishedClosure`, the `latest/` entry of its one package). Getting it
 * there: `@kolu/surface-remote`'s `pullClosure` — the host pulls the path from
 * agent-distro's cache and roots it (its header says what trust each form
 * needs), in the form `closureRoute` picks from the host's Nix: the
 * content-addressed rewrite, which needs no trust, or the signed package,
 * which needs the host's Nix to trust the login or the cache's key.
 *
 * A profile is locked on THIS machine and built here (`./profiles.ts`) — for
 * this machine's own system. A profile for another system is built in that
 * HOST's store instead: its `packages` can only be built by a machine of that
 * system, so kolu evaluates the profile here and lets the host's Nix build it.
 * Either way it is then shipped with `@kolu/surface-remote`'s `deliverClosure`
 * — the same route an agent's closure takes: content-addressed to a Linux host
 * when this machine's Nix and the host's handle the same form (no trust
 * needed), else sent as built, which the host takes only when its Nix trusts
 * the login — rooted either way. (A profile built on the host is already
 * there: that delivery only roots it.) A failure is worded by the seat it
 * stopped at: this machine's, when it could not stage the closure at all; the
 * host's, when the host would not take it. kolu's own words — the GC roots,
 * the trust fix a refusal names — stay here.
 */

import type { AgentDistroDelivery } from "@kolu/agent-distro/bake";
import {
  GC_ROOTS_DIR,
  PACKAGE_GC_ROOT,
  profileGcRoot,
} from "@kolu/agent-distro/gcRoots";
import {
  agentBinaryCache,
  closureRoute,
  DEFAULT_SSH_KEEPALIVE,
  deliverClosure,
  type FetchText,
  fetchClosureIndex,
  homeGcRoot,
  isLocalHost,
  makeStepBudget,
  PROVISION_STEP_MAX_EXPIRIES,
  PROVISION_STEP_SILENCE_BASE_MS,
  type PublishedClosure,
  pullClosure,
  readPublishedClosure,
  resolveHostNix,
  signedBecause,
} from "@kolu/surface-remote";
import type { DeliveryOps } from "./delivery.ts";
import { buildProfile, lockProfile } from "./profiles.ts";

/** The attribute upstream's index publishes its one package under
 *  (`<rev>/<system>/default.json`, and `latest/` on main). */
const PACKAGE_ATTRIBUTE = "default";

/** Where kolu roots a delivered path on the host `ssh` reaches
 *  (`@kolu/agent-distro/gcRoots`: the package, and each profile by its
 *  reference — padi prunes the profiles' as a stack lands). */
function gcRoot(ssh: string, name: string): string {
  const root = homeGcRoot(isLocalHost(ssh), `${GC_ROOTS_DIR}/${name}`);
  if (root === null)
    throw new Error(
      "HOME is unset, so the agents' GC root on this machine cannot be formed",
    );
  return root;
}

/** Read the newest published package for `system` off agent-distro's index
 *  at `index` — its `latest/` entry, through the framework's reader
 *  (`fetchText` injectable for tests). A 404 throws in words the host's
 *  failure line carries as is (upstream has not published that package); the
 *  reader's own errors (no answer, another status, not an entry) name the
 *  URL. */
export async function readPublishedPackage(
  index: string,
  system: string,
  fetchText: FetchText = fetchClosureIndex,
): Promise<PublishedClosure> {
  const read = await readPublishedClosure(
    fetchText,
    { rawBase: index },
    "latest",
    system,
    PACKAGE_ATTRIBUTE,
  );
  if (read.kind === "not-published")
    throw new Error(
      `agent-distro has not published its agents for ${system} yet`,
    );
  return read.entry;
}

/** The real operations, for `bake`'s index and cache. */
export function realDeliveryOps(bake: AgentDistroDelivery): DeliveryOps {
  // The interactive default on purpose: every ssh to a host shares ONE
  // ControlMaster keyed by its keepalive, padi's own dial's included.
  const keepalive = DEFAULT_SSH_KEEPALIVE;
  const binaryCache = agentBinaryCache({
    substituters: [bake.cache.url],
    trustedPublicKeys: [bake.cache.publicKey],
  });
  return {
    hostNixOf: (ssh) =>
      resolveHostNix(ssh, { onProgress: () => {}, keepalive }),
    published: (system) => readPublishedPackage(bake.index, system),
    lock: lockProfile,
    build: ({ rev, locked, hostSystem, host }) =>
      buildProfile({
        flake: bake.flake,
        rev,
        locked,
        hostSystem,
        ...(host === undefined
          ? {}
          : { host: { ssh: host.ssh, label: host.label, keepalive } }),
      }),
    ship: async ({
      ssh,
      label,
      hostNix,
      reference,
      path,
      hostBuilt,
      onProgress,
    }) => {
      const res = await deliverClosure({
        host: ssh,
        system: async () => hostNix.system,
        outPath: path,
        // Built on the seat that holds it — this machine for a same-system
        // profile, the host itself for another's — so a cache never has it:
        // named because a delivery is never cache-blind.
        binaryCache,
        published: null,
        // One root per reference ("latest", like the package's).
        rootPath: gcRoot(ssh, profileGcRoot(reference)),
        onProgress,
        onActivity: () => {},
        budget: makeStepBudget(
          PROVISION_STEP_SILENCE_BASE_MS,
          PROVISION_STEP_MAX_EXPIRIES,
        ),
        keepalive,
      });
      if (res.ok) return { ok: true, path: res.outPath };
      // A profile built in the HOST's store was only ever there — this machine
      // has nothing to stage, and did not hold it to begin with — so the host
      // is the machine to name, never this one.
      if (hostBuilt) {
        const why =
          res.kind === "not-delivered"
            ? `${label} no longer holds the ${reference} profile it built (${path}) — that machine's own store is the only place it was, so there is nothing here to send, and the next delivery builds it there again`
            : `${label} could not be asked for the ${reference} profile it built (${path})`;
        return { ok: false, message: `${why}: ${res.reason}` };
      }
      if (res.kind === "not-delivered" && res.at === "sender")
        return {
          ok: false,
          message: `the machine running kolu could not stage ${path} for ${label}: ${res.reason}`,
        };
      const why = `${label} could not take ${path}: ${res.reason}`;
      if (
        res.kind === "failed" ||
        res.asBuiltBecause === null ||
        isLocalHost(ssh)
      )
        return { ok: false, message: why };
      // Sent as built, and a build here is signed by no one: the host's Nix
      // must trust the login.
      return {
        ok: false,
        message: `${why}. ${label} was sent it as built here, signed by no one — ${res.asBuiltBecause} — and takes it only when its Nix trusts the login kolu connects as: on ${label}, add it to \`nix.settings.trusted-users\`.`,
      };
    },
    pull: async ({ ssh, label, hostNix, published, onProgress }) => {
      const route = closureRoute(hostNix, published);
      const { storePath } = route;
      // kolu's own root ("latest", like surface-remote's per-agent roots).
      const rootPath = gcRoot(ssh, PACKAGE_GC_ROOT);
      const res = await pullClosure({
        host: ssh,
        cacheUrl: bake.cache.url,
        storePath,
        ...(route.kind === "signed" ? { signedBy: bake.cache.publicKey } : {}),
        rootPath,
        onProgress,
        keepalive,
        // One delivery is one attempt: its root commit gets a fresh budget,
        // and upstream's schedule (not a redial loop) is what retries it.
        budget: makeStepBudget(
          PROVISION_STEP_SILENCE_BASE_MS,
          PROVISION_STEP_MAX_EXPIRIES,
        ),
      });
      if (res.ok) return { ok: true, bundle: storePath };
      if (res.kind === "failed") return { ok: false, message: res.reason };
      // Nix's own line inside kolu-server's words — and for a signed bundle,
      // why the host was sent it and the one-line fix for the trust it needs.
      const why = `${label} could not pull the agents (${storePath}) from agent-distro's cache (${bake.cache.url}): ${res.reason}`;
      if (route.kind === "content-addressed")
        return { ok: false, message: why };
      const who = isLocalHost(ssh)
        ? "the user kolu runs as"
        : "the login kolu connects as";
      return {
        ok: false,
        message: `${why}. ${label} is sent the signed agents — ${signedBecause(route.because, hostNix)} — and takes them only if its Nix trusts them: on ${label}, add ${who} to \`nix.settings.trusted-users\`, or agent-distro's cache key (${bake.cache.publicKey}) to \`nix.settings.trusted-public-keys\`.`,
      };
    },
  };
}
