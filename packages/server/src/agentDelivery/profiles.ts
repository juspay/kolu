/**
 * The profiles of the Agents setting, made deliverable — kolu-server's two
 * steps before a profile can go to a host, both run HERE, on the machine
 * running kolu (which already needs Nix and GitHub to provision padi):
 *
 *   - LOCK (`lockProfile`): a flake reference is fetched once with
 *     `nix flake prefetch` and pinned to the tree and revision it resolved to;
 *     a path (absolute, or `~/`) names a tree on this machine and is used as
 *     it is. So a `Custom…` path works on every host: the host never reads it.
 *   - BUILD (`buildProfile`): agent-distro's own `lib.mkProfile`, from the
 *     revision the host's package was published at, for the host's system,
 *     into a store path holding everything a launch reads — nothing is
 *     fetched, evaluated or compiled at launch. A profile for another system
 *     than this machine's is built in THAT host's store instead — its
 *     `packages` (the commands a launch puts on PATH) can only be built by a
 *     machine of that system, and no machine builds a Mac's binaries for it.
 *
 * Shipping the built path to a host is `./ops.ts`'s, beside the package's
 * pull. Every failure throws with Nix's own words — the cause on its first
 * line, Nix's whole output (capped) after it (`@kolu/agent-distro/failure`):
 * a profile that will not lock or build is said under its entry in Settings
 * and on the hosts it could not reach, never dropped.
 *
 * A profile is an Agent Plugin — its tree holds a `plugin.json`. A tree still
 * holding an `agent-distro.nix` does not build: upstream refuses that format,
 * and its message is what the red line under the row says, kolu adding none.
 */

import { type ExecFileException, execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  classifyReference,
  prefetchArgs,
  prefetchedTree,
} from "@juspay/agent-distro/profile/reference";
import { failureMessage } from "@kolu/agent-distro/failure";
import { parseProfileFile, profileFile } from "@kolu/agent-distro/profileFile";
import {
  buildSshProbeCommand,
  nixSshOpts,
  type SshKeepalive,
} from "@kolu/surface-remote";

/** A reference pinned: the tree it names (a store path, or a path on this
 *  machine) and, for a flake reference, the revision it was locked to. */
export interface LockedProfile {
  readonly reference: string;
  readonly tree: string;
  readonly rev?: string;
}

/** A profile built for a host's system: the store path it landed in — this
 *  machine's, or that host's own when it was built there (`buildProfile`'s
 *  `host`) — and the name and description the build gives itself. */
export interface BuiltProfile {
  readonly path: string;
  readonly name: string;
  readonly description: string;
}

/** A host to build a profile IN, when this machine cannot: the profile is for
 *  a system this machine's Nix cannot build, and its `packages` can only be
 *  built by a machine of that system. */
export interface BuildHost {
  /** The ssh destination of the host whose store the build belongs in. */
  readonly ssh: string;
  /** What words call the host. */
  readonly label: string;
  /** The dial's ssh dead-peer policy — the same one `./ops.ts` ships and pulls
   *  over, so Nix's own ssh rides the one shared `ControlMaster`. */
  readonly keepalive: SshKeepalive;
}

/** A failed command's own words — the cause's one line: its LAST `error:` and
 *  what follows, else its last line. Nix prints the trace that led to a
 *  `throw` above the thrown message, and the row under a profile must say the
 *  message, not the frames; the whole output follows it as evidence
 *  ({@link nixFailure}). The ssh `cat` that reads a profile back is read the
 *  same way, `error:` being ssh's own. */
export function nixWords(stderr: string, fallback: string): string {
  const text = stderr.trim();
  const at = text.lastIndexOf("error:");
  const words = (at < 0 ? (text.split("\n").at(-1) ?? "") : text.slice(at))
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" ");
  return words === "" ? fallback : words;
}

/** Locking a reference the first time fetches it; a build fetches agent-distro
 *  and nixpkgs the first time, and may substitute packages. */
const NIX_TIMEOUT_MS = 15 * 60_000;

/** How much of Nix's output kolu reads before it gives up on the run. */
const NIX_MAX_BUFFER = 64 * 1024 * 1024;

/** One small file's text, read off a host over ssh (`cat`): long enough for a
 *  slow link, never a hang. */
const HOST_READ_TIMEOUT_MS = 60_000;

/** A failed Nix run as one failure message: `what` and why — how the process
 *  ended when it was stopped (more output than kolu reads, the timeout, or a
 *  signal from elsewhere — the OOM killer, say), else Nix's own words — on the
 *  first line, and everything Nix printed after it as evidence. */
export function nixFailure(
  what: string,
  run: { readonly stderr: string; readonly error: ExecFileException },
  timeoutMs: number,
): string {
  const { stderr, error } = run;
  const headline =
    error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
      ? `${what}: nix printed more than kolu reads`
      : error.killed === true
        ? `${what}: nix did not finish in ${Math.round(timeoutMs / 60_000)} minutes and was stopped`
        : typeof error.signal === "string"
          ? `${what}: nix was killed by ${error.signal}`
          : `${what}: ${nixWords(stderr, error.message)}`;
  return failureMessage(headline, stderr);
}

function runNix(
  args: readonly string[],
  what: string,
  env?: Readonly<Record<string, string>>,
): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  execFile(
    "nix",
    [...args],
    {
      timeout: NIX_TIMEOUT_MS,
      maxBuffer: NIX_MAX_BUFFER,
      encoding: "utf8",
      // `execFile`'s env REPLACES the process's, so it is handed everything
      // Nix needs of it (PATH, HOME, …) plus the caller's own additions.
      ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
    },
    (error, stdout, stderr) => {
      if (error === null) resolve(stdout);
      else
        reject(new Error(nixFailure(what, { stderr, error }, NIX_TIMEOUT_MS)));
    },
  );
  return promise;
}

/** The `profile.json` a built profile has ON `host` — one `cat` over the dial's
 *  ssh, for a profile this machine never held. That file is a SYMLINK into the
 *  profile's own json tree (`mkProfile` joins them), which `nix store cat`
 *  refuses as "not a regular file"; the host's own `cat` follows it. A failure
 *  is worded as the ssh read it was, never as Nix: a stopped read is seconds
 *  old, not a Nix run. */
function profileOnHost(host: BuildHost, profile: string): Promise<string> {
  const file = profileFile(profile);
  const { command, args } = buildSshProbeCommand(
    { host: host.ssh, keepalive: host.keepalive },
    "cat",
    file,
  );
  const what = `the profile built on ${host.label} could not be read (${profile})`;
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  execFile(
    command,
    args,
    { timeout: HOST_READ_TIMEOUT_MS, encoding: "utf8" },
    (error, stdout, stderr) => {
      if (error === null) resolve(stdout);
      else
        reject(
          new Error(
            failureMessage(
              error.killed === true
                ? `${what}: no answer in ${Math.round(HOST_READ_TIMEOUT_MS / 1000)} seconds, and the read was stopped`
                : `${what}: ${nixWords(stderr, error.message)}`,
              stderr,
            ),
          ),
        );
    },
  );
  return promise;
}

/** Pin `reference` — see the module header. What a reference names, the
 *  fetch's arguments and where its answer put the tree are upstream's own
 *  rules (`@juspay/agent-distro/profile/reference`, which its launch reads a
 *  reference with); kolu-server runs the fetch itself, asynchronously, and
 *  reads nothing against a working directory — it has none of the user's — so
 *  a relative path is refused. */
export async function lockProfile(reference: string): Promise<LockedProfile> {
  const kind = classifyReference(reference, { home: homedir() });
  if (kind === null)
    throw new Error(
      /^\.\.?(\/|$)/.test(reference)
        ? `${reference}: a relative path names no profile here — use an absolute path, or one under ~/`
        : `${reference}: not a profile reference — a flake reference (github:owner/repo), an absolute path, or one under ~/`,
    );
  if ("path" in kind) return { reference, tree: kind.path };
  const what = `cannot fetch ${reference}`;
  const tree = prefetchedTree(
    JSON.parse(await runNix(prefetchArgs(kind.flake), what)),
  );
  if (tree === null)
    throw new Error(`${what}: nix flake prefetch gave no store path`);
  return {
    reference,
    tree: tree.path,
    ...(tree.rev === undefined ? {} : { rev: tree.rev }),
  };
}

/** Build `locked` for `hostSystem` with agent-distro's own `lib.mkProfile`,
 *  from `flake` at `rev` — the revision the host's package was published at,
 *  so the same nixpkgs and the same plugin reader as the launcher that reads
 *  the profile there, and a launch fetches, evaluates and compiles nothing.
 *
 *  WHERE the profile is built is `host`:
 *
 *   - absent: here, for this machine's own system — one build every host of
 *     that system shares, and the answer Settings shows. `mkProfile` drops a
 *     profile's `packages` when `hostSystem` is another system, and refuses
 *     one that has any: this machine cannot build them (its `hostSystem`).
 *   - present: in that host's own store — `--store ssh-ng://`, evaluated here
 *     (which is where the flake and the plugins are fetched), built there,
 *     for the host's own system. This is the only seat that can build the
 *     packages a launch there puts on PATH, so a profile that has any is
 *     never refused for the host it goes to. The result is in the host's
 *     store before it ships, and `ship` only roots it there.
 *
 *  Impure for `getFlake`, and for mkProfile locking a plugin named by a flake
 *  reference. */
export async function buildProfile(args: {
  readonly flake: string;
  readonly rev: string;
  readonly locked: LockedProfile;
  readonly hostSystem: string;
  /** The host whose store the build belongs in, when this machine's Nix
   *  cannot build the host's system (`./delivery.ts` compares them). */
  readonly host?: BuildHost;
}): Promise<BuiltProfile> {
  const { locked, host } = args;
  const what = `cannot build ${locked.reference} for ${args.hostSystem}`;
  // ONE choice — where the build happens — deciding four facts: the `system`
  // mkProfile builds for (the machine that BUILDS), the store Nix builds into
  // (this one, or the host's over ssh, both evaluated here, so the flake and
  // every plugin source stay local and are transferred), the env Nix's own ssh
  // needs, and where the built `profile.json` is read.
  const seat =
    host === undefined
      ? {
          system: "builtins.currentSystem",
          store: [] as readonly string[],
          env: undefined,
          profileJson: (path: string) =>
            readFileSync(profileFile(path), "utf8"),
        }
      : {
          system: JSON.stringify(args.hostSystem),
          store: ["--eval-store", "auto", "--store", `ssh-ng://${host.ssh}`],
          env: { NIX_SSHOPTS: nixSshOpts(host.keepalive) },
          profileJson: (path: string) => profileOnHost(host, path),
        };
  const expr = `(builtins.getFlake ${JSON.stringify(`${args.flake}/${args.rev}`)}).lib.mkProfile { system = ${seat.system}; hostSystem = ${JSON.stringify(args.hostSystem)}; profile = ${JSON.stringify(locked.tree)}; }`;
  const out = await runNix(
    [
      "build",
      "--impure",
      ...seat.store,
      "--no-link",
      "--print-out-paths",
      "--expr",
      expr,
    ],
    what,
    seat.env,
  );
  const path = out.trim().split("\n").at(-1) ?? "";
  if (!path.startsWith("/"))
    throw new Error(`${what}: nix build printed no store path`);
  const file = parseProfileFile(await seat.profileJson(path));
  return { path, name: file.name, description: file.description };
}
