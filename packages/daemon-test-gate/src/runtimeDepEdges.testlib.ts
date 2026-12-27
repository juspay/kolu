/**
 * The shared dependency-edge walker behind each daemon's `buildId.closure.test.ts`
 * guard (juspay/kolu#2094).
 *
 * A daemon's `<PREFIX>_BUILD_ID` staleKey is DERIVED in nix: the identity
 * recipe hashes the transitive package.json `dependencies` closure of the
 * daemon's package (`mkWorkspaceClosure`'s `depClosure`, in
 * `packages/surface-daemon/nix/workspace-closure.nix`, minus the daemon's
 * documented `stableLeaves`). No hand-kept file list, no mirror — but the
 * derivation is sound only if the manifests are an honest map of what the
 * daemon process can load. pnpm's isolated node_modules already guarantees an
 * import resolves only through a DECLARED edge; what it does NOT distinguish is
 * `dependencies` from `devDependencies` — a runtime module riding a
 * devDependency link works in every dev install while being invisible to the
 * closure nix hashes, which is exactly the silent stale-daemon hole #2094
 * documents.
 *
 * So this walker enforces the sharper invariant the derivation keys on: from a
 * daemon's entry files, every reachable RUNTIME import (type-only edges are
 * erased and exempt) must be declared in the importing package's
 * `dependencies` — never a devDependency. `depClosure` follows ANY dependency
 * edge whose target is a member (that is what lets it cross a pin boundary);
 * the `workspace:` protocol is the LOUDNESS tripwire in a pnpm monorepo — it is
 * only spellable for a workspace member, so an edge using it whose target is
 * missing from `members` fails nix eval instead of quietly leaving the closure.
 * This walker holds the same rule from the TS side, for the members pnpm
 * discovers in the workspace: their edges must use `workspace:` (a pinned
 * member is spelled however the consuming manifest spells a pin, so it owes
 * only presence — see the pinned-member note below). Test files are never
 * walked (entries are runtime roots), so devDependencies remain exactly what
 * they should be: test-only.
 *
 * `@babel/parser` is a RUNTIME `dependency` of this package, not a
 * devDependency, even though the walker only ever runs from tests: an external
 * consumer resolving this walker out of a `@kolu/*` pin installs the pin's
 * `dependencies` and NOT its devDependencies, so a devDependency edge here
 * would leave their gate unable to import its own parser.
 *
 * ── Pinned members (juspay/kolu#2096) ──
 * The identity machinery graduated out of kolu, so this walker now serves
 * EXTERNAL surface consumers too — repos that vendor a `@kolu/*` package from a
 * content-addressed pin (a nix fetch, a git submodule) instead of the pnpm
 * workspace. `pinnedMembers` names those: `{ <package name>: <absolute dir> }`.
 * A pinned member is walked exactly like a workspace member — its internal
 * relative imports and its own bare edges are checked the same way (ownership
 * is by nearest package.json, so files under a pinned dir need no special
 * casing) — with ONE difference, the protocol rule. `workspace:*` is a pnpm
 * spelling; a pin is declared however the consuming manifest spells a pin (a
 * file: path, a version, a catalog entry), so a pinned edge is required only to
 * be PRESENT in the importer's `dependencies`, at any protocol. A name given in
 * `pinnedMembers` that pnpm ALSO discovers as a workspace member is ambiguous
 * identity — two directories claiming one name — and throws; the caller must
 * pick one.
 *
 * Also home to the pnpm-workspace.yaml discovery helpers (`workspacePatterns`,
 * `packageDirsUnder`, `workspacePackageRoots`) shared with
 * `no-ungated-forks.test.ts` — one parse of the one source of truth for what a
 * workspace package is.
 */

import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parse } from "@babel/parser";
import { Yaml } from "effect/encoding";

// ── Workspace discovery (pnpm-workspace.yaml is the one source of truth) ──────

/** The `packages:` patterns from `pnpm-workspace.yaml`. A tiny hand parse (no
 *  `yaml` dep in this zero-dep leaf): the top-level `packages:` block's
 *  `- <pattern>` list entries, stopping at the next column-0 key. */
export function workspacePatterns(repoRoot: string): string[] {
  const raw = readFileSync(join(repoRoot, "pnpm-workspace.yaml"), "utf8");
  const out: string[] = [];
  let inPackages = false;
  for (const line of raw.split("\n")) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (!inPackages) continue;
    const item = /^\s*-\s*(.+?)\s*$/.exec(line);
    if (item?.[1] !== undefined) {
      out.push(item[1].replace(/\s+#.*$/, "").replace(/^["']|["']$/g, ""));
      continue;
    }
    // A column-0 non-comment line ends the block (e.g. `packageExtensions:`).
    if (/^\S/.test(line) && !line.startsWith("#")) break;
  }
  return out;
}

/** Every directory (recursively, excluding node_modules) that contains a
 *  package.json under `base`, mirroring pnpm's `**` expansion. */
export function packageDirsUnder(base: string): string[] {
  const out: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(base, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return out;
    throw err; // a real traversal error is surfaced, never swallowed as "no package"
  }
  if (entries.some((e) => e.isFile() && e.name === "package.json"))
    out.push(base);
  for (const e of entries) {
    if (e.isDirectory() && e.name !== "node_modules") {
      out.push(...packageDirsUnder(join(base, e.name)));
    }
  }
  return out;
}

/** Every workspace package ROOT, derived recursively from the workspace patterns. */
export function workspacePackageRoots(repoRoot: string): string[] {
  const roots = new Set<string>();
  for (const pattern of workspacePatterns(repoRoot)) {
    if (pattern.endsWith("/**")) {
      for (const dir of packageDirsUnder(
        join(repoRoot, pattern.slice(0, -3)),
      )) {
        roots.add(dir);
      }
    } else {
      for (const dir of packageDirsUnder(join(repoRoot, pattern)))
        roots.add(dir);
    }
  }
  return [...roots];
}

/**
 * The `packageExtensions` edges this pnpm workspace declares: `member → dep →
 * spec`.
 *
 * WHY A MANIFEST WALK NEEDS THEM. A GRAFTED member's manifest is authored in the
 * UPSTREAM workspace, where the `@kolu/*` sources it imports are hydrated from a
 * pin rather than declared — naming one there would send its package manager to
 * a registry for a package that is not published. In THIS workspace the edge is
 * real and IS declared, in `pnpm-workspace.yaml`'s `packageExtensions` (pnpm's own
 * way to say "this member also depends on that one"), and pnpm links kolu's
 * workspace copy in because of it. A walk that read manifests alone would
 * therefore miss an edge a hydrating consumer has to copy, and an import walk
 * would report it undeclared.
 *
 * Parsed with Effect's YAML — the same choice `packages/tests/governance/
 * effectPin.ts` makes for this same file, and for the same reason: the input is
 * machine-generated, and this repo already depends on Effect here. */
export function workspacePackageExtensions(
  repoRoot: string,
): Map<string, Record<string, string>> {
  const raw = readFileSync(join(repoRoot, "pnpm-workspace.yaml"), "utf8");
  const parsed = Yaml.parse(raw) as {
    packageExtensions?: Record<string, Record<string, unknown>>;
  };
  const out = new Map<string, Record<string, string>>();
  for (const [member, extension] of Object.entries(
    parsed.packageExtensions ?? {},
  )) {
    const deps: Record<string, string> = {};
    for (const section of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      const entries = extension[section];
      if (entries === undefined || typeof entries !== "object") continue;
      for (const [dep, spec] of Object.entries(
        entries as Record<string, unknown>,
      )) {
        if (typeof spec === "string") deps[dep] = spec;
      }
    }
    if (Object.keys(deps).length > 0) out.set(member, deps);
  }
  return out;
}

/**
 * The GRAFTED members — the packages kolu does not own: it copies their bytes out
 * of an npins pin (`osfacts-client` from `osfacts`, the `@odu/*` trio from `odu`)
 * and gitignores them. Package name → its REPO-RELATIVE directory, exactly as the
 * artifact spells it (`odu/service-client`), so a caller that wants an absolute
 * path joins `repoRoot` itself and a caller that wants a manifest path appends.
 *
 * READ FROM THE EMITTED ARTIFACT, not re-derived from how the workspace file
 * happens to spell a member. `nix/consumer-closure.json` is where `consumer.nix`
 * and the emitter already agree about which members are pins and which revision
 * each came from — a fact Nix derives from its own `pinnedPins` — and a walk that
 * inferred "grafted" from "the entry is a path rather than a glob" would be a
 * second reading of the same fact, one workspace-file edit away from disagreeing
 * with the pin it names. A repo with no artifact (an external consumer walking
 * its own tree) simply has no grafted members.
 */
export function graftedMembers(repoRoot: string): Map<string, string> {
  const names = new Map<string, string>();
  let parsed: { members?: Record<string, { dir?: string; pin?: unknown }> };
  try {
    parsed = JSON.parse(
      readFileSync(join(repoRoot, "nix", "consumer-closure.json"), "utf8"),
    ) as typeof parsed;
  } catch {
    return names;
  }
  for (const [name, member] of Object.entries(parsed.members ?? {})) {
    if (member.pin !== undefined && member.dir !== undefined) {
      names.set(name, member.dir);
    }
  }
  return names;
}

/** Every workspace member's manifest, cached by package DIRECTORY. One parse per
 *  file no matter how many walks ask — the two walks below both read most of the
 *  tree's manifests. */
/** Keyed by (dir, mtime), NOT by dir alone.
 *
 *  The cache is module-scope so both walks below share one read of each
 *  manifest, and module scope in a vitest worker outlives a single test run.
 *  A dir-only key would therefore serve the pre-edit manifest for the rest of
 *  the worker's life — under `vitest --watch`, which is precisely the loop
 *  someone is in when they are iterating on a manifest to see one of these
 *  gates flip. A drift detector that caches the thing it detects drift in,
 *  and reports green against a graph that no longer matches disk, is worse
 *  than no cache: the answer it gives is the answer you were trying to change.
 *
 *  The stamp and the bytes come from ONE open handle — `openSync` once, then
 *  `fstatSync` and `readFileSync` on that fd. Stat-by-path-then-read-by-path
 *  is a check-then-use race (CodeQL's `js/file-system-race`, which caught the
 *  first cut of this): the path can be replaced between the two calls, and the
 *  cache would then pair one file's mtime with another file's contents — a
 *  staleness bug of exactly the kind this key exists to prevent, but now
 *  undetectable. One handle cannot be re-resolved out from under itself.
 *
 *  Cost is one `open`/`close` per manifest against a read we were already
 *  paying for, so correctness here costs approximately nothing. */
const manifests = new Map<string, { mtimeMs: number; manifest: Manifest }>();
function manifestOf(dir: string): Manifest {
  const fd = openSync(join(dir, "package.json"), "r");
  try {
    const { mtimeMs } = fstatSync(fd);
    const hit = manifests.get(dir);
    if (hit !== undefined && hit.mtimeMs === mtimeMs) return hit.manifest;
    const manifest = JSON.parse(readFileSync(fd, "utf8")) as Manifest;
    manifests.set(dir, { mtimeMs, manifest });
    return manifest;
  } finally {
    closeSync(fd);
  }
}

/** name → package dir, from pnpm's own membership. Nameless members (the
 *  e2e-only `packages/tests`) cannot be depended on or imported BY NAME, so no
 *  edge can reach them and they are skipped — the one rule both walks below
 *  need, stated once. */
function membersByName(repoRoot: string): Map<string, string> {
  const members = new Map<string, string>();
  for (const dir of workspacePackageRoots(repoRoot)) {
    const name = manifestOf(dir).name;
    if (name !== undefined) members.set(name, dir);
  }
  return members;
}

// ── AST import extraction ─────────────────────────────────────────────────────

type AstNode = {
  type: string;
  [key: string]: unknown;
};

const isAstNode = (value: unknown): value is AstNode =>
  value !== null &&
  typeof value === "object" &&
  "type" in value &&
  typeof (value as { type?: unknown }).type === "string";

function visitAst(node: AstNode, visit: (node: AstNode) => void): void {
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const item of value) if (isAstNode(item)) visitAst(item, visit);
    } else if (isAstNode(value)) {
      visitAst(value, visit);
    }
  }
}

const stringLiteralValue = (node: unknown): string | null =>
  isAstNode(node) &&
  (node.type === "StringLiteral" || node.type === "DirectiveLiteral") &&
  typeof node.value === "string"
    ? node.value
    : null;

/** The RUNTIME import specifiers of `file`. Type-only edges (`import type`,
 *  `export type`, `import("…")` in a type position) are erased by tsx/tsc and
 *  deliberately skipped: a type may legitimately ride a devDependency without
 *  the daemon loading a byte of it. */
/** The specifiers a file imports.
 *
 *  `includeTypeOnly` decides whether `import type` / `export type` edges
 *  count. Both answers are right, for different questions:
 *
 *  - For a DAEMON's build identity, a type edge is erased before anything
 *    runs, so it contributes no bytes and must not move a staleKey. That is
 *    the default, and it is why this walker skipped them from the start.
 *  - For what a CONSUMER must install, a type edge is as load-bearing as a
 *    value one — this repo ships raw TypeScript, so the consumer's `tsc`
 *    resolves it and fails with TS2307 when it cannot. A package can leave a
 *    manifest while staying in the program, which is the one shape that hides
 *    from a runtime-only walk.
 *
 *  That second case is not hypothetical: it is how `osfacts-client` came to be
 *  moved to `devDependencies` on the strength of "every non-test use is
 *  `import type`" and broke the first out-of-repo consumer's build three type
 *  sites later (juspay/kolu#2216). The seam it types, `ReadSocketHolders`, is
 *  public API that every consumer implements. */
function importsOf(file: string, includeTypeOnly: boolean): string[] {
  const ast = parse(readFileSync(file, "utf8"), {
    sourceFilename: file,
    sourceType: "module",
    createImportExpressions: true,
    plugins: file.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
  }) as unknown as AstNode;
  const specs = new Set<string>();
  visitAst(ast, (node) => {
    if (
      (node.type === "ImportDeclaration" ||
        node.type === "ExportNamedDeclaration" ||
        node.type === "ExportAllDeclaration") &&
      (includeTypeOnly ||
        (node.importKind !== "type" && node.exportKind !== "type"))
    ) {
      const spec = stringLiteralValue(node.source);
      if (spec) specs.add(spec);
    }
    if (node.type === "ImportExpression") {
      const spec = stringLiteralValue(node.source);
      if (spec) specs.add(spec);
    }
  });
  return [...specs];
}

// ── Manifest + resolution machinery ───────────────────────────────────────────

export type Manifest = {
  name?: string;
  main?: string;
  exports?: Record<string, unknown>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

/** Resolve a base path to the `.ts`/`.tsx` file it names, or null for a
 *  non-source asset (`.json`/`.css`/`.js`) — inert to the staleKey (nix's
 *  fileFilter drops it too), so the walk skips it. */
function resolveSourceFile(base: string): string | null {
  const cands = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  for (const c of cands) {
    if (
      (c.endsWith(".ts") || c.endsWith(".tsx")) &&
      existsSync(c) &&
      statSync(c).isFile()
    ) {
      return c;
    }
  }
  return null;
}

/** The package name a bare specifier addresses: two segments when scoped
 *  (`@kolu/surface-daemon-supervisor/states` → `@kolu/surface-daemon-supervisor`),
 *  one otherwise (`kaval/foo` → `kaval`). */
const packageNameOf = (spec: string): string => {
  const segs = spec.split("/");
  return spec.startsWith("@")
    ? segs.slice(0, 2).join("/")
    : (segs[0] as string);
};

/** Resolve a bare/subpath specifier into a member package's `src` file (a
 *  workspace member or a pinned one — same on-disk shape), via its `exports`
 *  map (falling back to `main`, then `./src/<subpath>`). */
function resolveMemberFile(
  pkgDir: string,
  pkgName: string,
  spec: string,
  manifest: Manifest,
): string | null {
  const sub = spec === pkgName ? "." : `.${spec.slice(pkgName.length)}`;
  const pick = (v: unknown): string | undefined => {
    if (typeof v === "string") return v;
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      const t = o.default ?? o.import ?? o.node ?? Object.values(o)[0];
      return typeof t === "string" ? t : undefined;
    }
    return undefined;
  };
  const exp = manifest.exports ?? {};
  const target =
    pick(exp[sub]) ??
    (sub === "."
      ? (pick(exp["."]) ??
        (typeof manifest.main === "string" ? manifest.main : "./src/index"))
      : undefined) ??
    `./src/${spec.slice(pkgName.length + 1)}`;
  return resolveSourceFile(resolve(pkgDir, target));
}

export type DepEdgeViolation = {
  /** Repo-relative importing file. */
  file: string;
  /** The import specifier as written. */
  spec: string;
  /** The importing package's name. */
  owner: string;
  problem:
    | "undeclared" // not in the owner's dependencies (nor devDependencies)
    | "dev-dependency" // runtime code riding a devDependency edge
    | "non-workspace-protocol"; // a workspace member declared without workspace:*
};

/**
 * Walk the runtime import closure from `entries` and check every edge against
 * the importing package's manifest. Returns the violations (empty = the
 * manifests honestly describe the daemon's loadable closure, so nix's derived
 * staleKey is sound), the packages reached, and the cross-package SPECIFIERS
 * crossed to reach them.
 *
 * The specifiers are not a nicety. A package answers "may I depend on this at
 * all"; a specifier answers "through which DOOR" — and for a repo that ships raw
 * TypeScript, the door is what a consumer's `tsc` compiles. Reaching
 * `@kolu/surface-daemon/control-core` costs a consumer one schema module;
 * reaching bare `@kolu/surface-daemon` costs it the barrel, which re-exports the
 * daemon main loop. Both read as "`@kolu/surface-daemon`" to a package-level
 * check, which is exactly how a module documented BROWSER-SAFE came to pull a
 * daemon's signal handling into an out-of-repo consumer's program
 * (juspay/kolu#2216, found by that consumer rather than by this walk).
 */
export function walkRuntimeDepEdges(opts: {
  repoRoot: string;
  entries: string[];
  /** Absolute directories of PINNED members — packages consumed from a
   *  content-addressed pin rather than the pnpm workspace — keyed by package
   *  name. Walked like workspace members; see the pinned-member note above for
   *  the one rule that differs (protocol) and the ambiguity that throws. */
  pinnedMembers?: Record<string, string>;
  /** Count `import type` / `export type` edges as real. Off by default (a type
   *  edge is erased and contributes nothing to a daemon's build identity); ON
   *  for the question "what must a consumer of this package install", because
   *  this repo ships raw TypeScript and the consumer's `tsc` resolves them.
   *  See {@link importsOf}. */
  includeTypeOnly?: boolean;
}): {
  violations: DepEdgeViolation[];
  reachedPackages: string[];
  reachedSpecifiers: string[];
} {
  const {
    repoRoot,
    entries,
    pinnedMembers = {},
    includeTypeOnly = false,
  } = opts;

  const members = membersByName(repoRoot);
  // A member's declared runtime edges: its own manifest, PLUS what this workspace
  // declares for it in `packageExtensions` (see that reader — a grafted member's
  // manifest cannot name the `@kolu/*` packages it imports).
  const extensions = workspacePackageExtensions(repoRoot);
  const declaredEdge = (owner: Manifest, pkgName: string): string | undefined =>
    extensions.get(owner.name ?? "")?.[pkgName] ??
    owner.dependencies?.[pkgName];
  // Only workspace-discovered names owe the `workspace:` protocol; a pin is
  // spelled however the consumer's manifest spells pins, so the two membership
  // kinds are indexed together for walking but kept apart for that one rule.
  const workspaceNames = new Set(members.keys());
  for (const [name, dir] of Object.entries(pinnedMembers)) {
    const workspaceDir = members.get(name);
    if (workspaceDir !== undefined) {
      throw new Error(
        `ambiguous member identity: '${name}' is given as a pinned member (${dir}) but pnpm also discovers it in the workspace (${relative(repoRoot, workspaceDir)}) — pick one (drop it from pinnedMembers, or from pnpm-workspace.yaml)`,
      );
    }
    members.set(name, dir);
  }

  /** The package dir owning `file`: its nearest package.json ancestor. */
  const ownerDirOf = (file: string): string => {
    let dir = dirname(file);
    while (!existsSync(join(dir, "package.json"))) {
      const parent = dirname(dir);
      if (parent === dir)
        throw new Error(`no package.json ancestor for ${file}`);
      dir = parent;
    }
    return dir;
  };

  const violations: DepEdgeViolation[] = [];
  const reached = new Set<string>();
  // Every cross-package specifier the walk crossed — the DOOR, not just the
  // package. See the header on why the two are different questions.
  const crossed = new Set<string>();
  const visited = new Set<string>();
  const stack = [...entries];
  while (stack.length > 0) {
    const file = stack.pop() as string;
    if (visited.has(file)) continue;
    visited.add(file);
    const ownerDir = ownerDirOf(file);
    const owner = manifestOf(ownerDir);
    const ownerName = owner.name ?? relative(repoRoot, ownerDir);
    reached.add(ownerName);
    for (const spec of importsOf(file, includeTypeOnly)) {
      if (spec.startsWith(".")) {
        const r = resolveSourceFile(resolve(dirname(file), spec));
        if (r) stack.push(r); // null = inert asset (.json/.css/.js), skip
        continue;
      }
      if (spec.startsWith("node:")) continue;
      const pkgName = packageNameOf(spec);
      const memberDir = members.get(pkgName);
      if (pkgName !== ownerName) {
        crossed.add(spec);
        const declared = declaredEdge(owner, pkgName);
        if (declared === undefined) {
          violations.push({
            file: relative(repoRoot, file),
            spec,
            owner: ownerName,
            problem:
              owner.devDependencies?.[pkgName] === undefined
                ? "undeclared"
                : "dev-dependency",
          });
        } else if (
          workspaceNames.has(pkgName) &&
          !declared.startsWith("workspace:")
        ) {
          violations.push({
            file: relative(repoRoot, file),
            spec,
            owner: ownerName,
            problem: "non-workspace-protocol",
          });
        }
      }
      if (memberDir !== undefined) {
        const f = resolveMemberFile(
          memberDir,
          pkgName,
          spec,
          manifestOf(memberDir),
        );
        if (f === null) {
          throw new Error(
            `unresolved member import '${spec}' from ${relative(repoRoot, file)}`,
          );
        }
        stack.push(f);
      }
    }
  }

  return {
    violations: violations.sort((a, b) =>
      `${a.file} ${a.spec}`.localeCompare(`${b.file} ${b.spec}`),
    ),
    reachedPackages: [...reached].sort(),
    reachedSpecifiers: [...crossed].sort(),
  };
}

// ── The DECLARED closure (the TS mirror of nix's `depClosure`) ────────────────

/** A member's DECLARED runtime edges: `dependencies` + `peerDependencies`
 *  (never `devDependencies` — they never ship, and a hydrating consumer that
 *  copies a directory installs only what it declares at runtime), plus what this
 *  workspace declares for the member in `packageExtensions` — an edge a GRAFTED
 *  member's manifest cannot spell, because the `@kolu/*` packages its source
 *  imports do not exist in the repo it is authored in (see
 *  {@link workspacePackageExtensions}). Spec string per package name, later
 *  spreads winning, which is what makes the extension an override.
 *
 *  One spelling: the closure walk below and the consumer-closure emitter
 *  (`packages/tests/governance/consumerClosure.ts`) both ask this question, and
 *  an adjacency that disagreed with the closure built on it is a gate grading
 *  itself against the wrong graph. */
export function declaredRuntimeEdges(
  manifest: Manifest,
  extension: Record<string, string> | undefined,
): Record<string, string> {
  return {
    ...manifest.dependencies,
    ...manifest.peerDependencies,
    ...extension,
  };
}

/**
 * The transitive RUNTIME-dependency closure of `entries` over workspace members —
 * what a consumer that VENDORS a package directory actually has to copy, whose
 * manifests it then installs from its own workspace, and (as `externals`) the
 * npm packages those manifests leave for it to install.
 *
 * Distinct from {@link walkRuntimeDepEdges}, and both are needed: that one walks
 * the IMPORT graph (what the code reaches), this one walks the MANIFEST graph
 * (what the packaging costs). A package can sit in the manifest closure while no
 * import path reaches it — and a hydrating consumer pays for it anyway, which is
 * exactly the failure the padi/padi-client split exists to fix. A guard that
 * asked only the import question would pass while the manifest still dragged a
 * PTY host in.
 *
 * ONE edge rule, used for both answers. A runtime edge is a `dependencies` OR a
 * `peerDependencies` entry: a peer is an import like any other, and the
 * arrangement it names — "the app supplies the runtime" — IS what a hydrating
 * consumer's own root manifest is. Deciding that twice is how the member walk and
 * the externals tally come to disagree, and the disagreement is invisible until a
 * workspace member is first reached through a peer edge: it would never enter the
 * closure (so its own subtree goes unwalked) and would be reported as a
 * third-party package. `devDependencies` are deliberately not followed — they
 * never ship, and a hydrating consumer never installs them.
 *
 * This mirrors `mkWorkspaceClosure`'s `depClosure` in nix
 * (`packages/surface-daemon/nix/workspace-closure.nix`), which follows the
 * `dependencies` projection of the same rule because it answers a narrower
 * question — which sources the daemon IDENTITY hashes. No workspace member is
 * peer-depended on today, so the two answers coincide, and
 * `packages/tests/governance/closureWalk.ts` holds them to that by machine: the
 * day a member arrives through a peer edge the conformance check fails, which is
 * the right moment to decide whether the daemon id should cover it — rather than
 * two walks drifting apart in silence.
 *
 * A name in `entries` that is not a workspace member throws: naming a package
 * that does not exist is a stale caller, and answering it with a quiet empty
 * closure is how a gate passes vacuously.
 */
export function declaredDependencyClosure(opts: {
  repoRoot: string;
  entries: readonly string[];
}): { names: string[]; manifestPaths: string[]; externals: string[] } {
  const { repoRoot, entries } = opts;

  const dirOf = membersByName(repoRoot);
  const extensions = workspacePackageExtensions(repoRoot);

  // name → dir for every member REACHED, so the manifest paths below come out of
  // the walk itself rather than a second lookup that has to assert its own hits.
  const reached = new Map<string, string>();
  const outside = new Set<string>();
  const stack = [...entries];
  while (stack.length > 0) {
    const name = stack.pop() as string;
    if (reached.has(name)) continue;
    const dir = dirOf.get(name);
    if (dir === undefined) {
      throw new Error(
        `declaredDependencyClosure: '${name}' is not a workspace member — a stale entry answered with an empty closure is a gate that passes vacuously`,
      );
    }
    reached.set(name, dir);
    for (const dep of Object.keys(
      declaredRuntimeEdges(manifestOf(dir), extensions.get(name)),
    )) {
      if (dirOf.has(dep)) stack.push(dep);
      else outside.add(dep);
    }
  }

  return {
    names: [...reached.keys()].sort(),
    manifestPaths: [...reached.values()]
      .map((dir) =>
        relative(repoRoot, join(dir, "package.json")).split(sep).join("/"),
      )
      .sort(),
    externals: [...outside].sort(),
  };
}
