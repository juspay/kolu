# Stable workspace build inputs shared by Kolu and its independently evaluated
# example flakes. Keep these below the app composer: callers need the source and
# dependency closure, not Kolu's wrappers, remote-agent policy, or daemon
# identities.
{ pkgs }:
let
  inherit (pkgs) lib;
  sources = import ../npins;

  # App version — the SINGLE source of truth is packages/server/package.json.
  version = (lib.importJSON ../packages/server/package.json).version;

  # The dependency-closure machinery, owned by @kolu/surface-daemon (location is
  # structure — it is the third piece of the daemon-identity capability, next to
  # the recipe that bakes the id and the TS half that reads it back). kolu is one
  # consumer of it; drishti/odu are the others (juspay/kolu#2096).
  #
  # No `mustCover` — every @kolu member here is LOCAL, so the `workspace:`
  # protocol rule already catches a stale members map; a consumer that reaches
  # the framework tier THROUGH a pin is the one that needs the by-name tripwire.
  #
  # `members` is inherited for THIS file's own `fileset` split below; only
  # `identityInputs` is re-exported (default.nix is the sole consumer, and it
  # takes version/src/fileset/pnpmDeps/identityInputs).
  inherit ((import ../packages/surface-daemon/nix/workspace-closure.nix {
    inherit lib;
  }).mkWorkspaceClosure { members = rawMembers; pinned = pinnedNames; })
    members identityInputs depClosure;

  # The members that are PINS, not directories in this repo — spelled ONCE, and
  # read by both things that must agree about it: `mkWorkspaceClosure` (which
  # type-checks each value against the declaration and routes a pin into
  # `identityInputs.pinnedSources` instead of the hashed fileset) and the
  # repo-rooted `fileset` below (which cannot carry a store path, so `src`
  # grafts it in instead).
  #
  # It is a MAPPING rather than a list because the name → PIN is the one fact
  # about a pinned member that nothing can derive. By the time anything reads
  # `members."osfacts-client"` it is already a plain store-path STRING —
  # `sources.osfacts + "/client-ts"` coerces the attrset away — and a store path
  # carries neither a revision nor the name of the pin it came from. Everything
  # else IS derivable and is derived below, so this stays a mapping and never
  # grows into a second hand-kept list.
  #
  # DECLARED, never sniffed from how the value is spelled. Two location tests
  # were tried before this list existed and both were wrong: `lib.isStorePath`
  # holds only for a store ROOT (`/nix/store/<hash>-name`), so a grafted
  # SUBPATH (`…-source/client-ts`) sails through it; and prefix-matching
  # `storeDir` is true for EVERY member once default.nix is re-imported from
  # the assembled agent tree (mkProvenAgentSource) — that tree is itself a
  # store path, so the filter emptied the whole workspace and the agent source
  # lost every package. A declaration does not depend on where the evaluation
  # is rooted; see workspace-closure.nix's doorstep note.
  pinnedPins = {
    "osfacts-client" = "osfacts";
    # odu's service contract and its dependency closure — the half of odu a
    # client of the service holds (see the graft note below). Three members
    # because the closure is three packages, not one: `service-client` re-publishes
    # the durable record shapes from `run-history`, which reaches the node-status
    # vocabulary of `run-client`.
    "@odu/service-client" = "odu";
    "@odu/run-client" = "odu";
    "@odu/run-history" = "odu";
    # agent-distro's own vocabulary — its runtime tree (`src/`), which names
    # itself `@juspay/agent-distro` and exports the updater's pure modules (the
    # due rule, the history line, the versions file, `--list --json`), the
    # state directory's file names (`update/state`), the history log's one
    # writer (`update/history-log`) and the profile-reference rules
    # (`profile/reference`). `@kolu/agent-distro`, padi and kolu-server import
    # them rather than repeat them.
    "@juspay/agent-distro" = "agent-distro";
    # corvu-next's dialog, drawer, resizable and tooltip, and the six helper
    # packages they depend on — the Solid 2 port of corvu the client renders.
    # These ten are GRAFTED from the pin's BUILD rather than its source
    # (`builtPins` below); the pin's source is still where eval reads them.
    "@corvu-next/dialog" = "corvu-next";
    "@corvu-next/drawer" = "corvu-next";
    "@corvu-next/resizable" = "corvu-next";
    "@corvu-next/tooltip" = "corvu-next";
    "@corvu-next/utils" = "corvu-next";
    "@corvu-next/presence" = "corvu-next";
    "@corvu-next/dismissible" = "corvu-next";
    "@corvu-next/focus-trap" = "corvu-next";
    "@corvu-next/prevent-scroll" = "corvu-next";
    "@corvu-next/transition-size" = "corvu-next";
    # xterm.js's screen-saving addon, patched to write OSC 8 hyperlinks — the
    # serializer kaval's mirror and the client's redraws run through. GRAFTED
    # from the pin's BUILD as well (`builtPins` below).
    "@xterm/addon-serialize" = "xterm-addon-serialize";
  };
  pinnedNames = builtins.attrNames pinnedPins;

  # The pins whose members' BYTES are grafted from a BUILD of the pin rather
  # than from its source tree: pin name → the derivation whose output holds
  # them, laid out like the source (`$out/packages/<dir>`,
  # `$out/addons/<dir>`), so a member's `subdir` names the same place in both.
  #
  # corvu-next's packages are consumed through `dist/`: they point their
  # `exports` there and import through a per-package `@src/*` alias nothing
  # outside the package can resolve. See nix/packages/corvu-next.nix. The
  # xterm.js addon is consumed through its bundles in `lib/`, for the same
  # reason: its source imports xterm.js's own internals through path aliases.
  # See nix/packages/xterm-addon-serialize.nix. Exported, so `just install`
  # grafts the SAME build this file does rather than a second one of its own.
  builtPins = {
    corvu-next = pkgs.corvu-next;
    xterm-addon-serialize = pkgs.xterm-addon-serialize;
  };

  # A MEMBER'S DIRECTORY IS READ AT EVAL TIME, SO IT IS ALWAYS THE PIN'S
  # SOURCE — never a path inside `builtPins`'s output.
  #
  # `mkWorkspaceClosure` reads every member's `package.json` while it checks
  # the map and again while it walks dependency edges. A member pointed inside
  # a derivation makes that read an IMPORT FROM DERIVATION: `nix eval` of ANY
  # attr of this tree — `.#padi.drvPath` included — must first REALISE that
  # build. The machine that pays for it is the one that can least afford to:
  # `@kolu/surface-remote`'s `resolveAgentDrv` evaluates
  # `<baked-source>#packages.<system>.padi-agent.drvPath` on the BINDER to
  # learn which closure to ship, and a binder with no cache and no corvu-next
  # in its store (it is a build input of the client, in no runtime closure)
  # went off to compile corvu-next, stdenv and the bootstrap tools from source
  # — offline, so the eval failed and provisioning never shipped anything
  # (`nix/home/example/adoption/offline-provision.nix`). Resolving an agent
  # must stay a pure evaluation; `ci::agent-flake-nix` evaluates the exposed
  # attrs with import-from-derivation DISABLED so this cannot come back.
  #
  # The source answers both eval-time questions exactly as the build would:
  # the built manifest IS the source manifest minus `devDependencies` and
  # `scripts` (nix/packages/corvu-next.nix and
  # nix/packages/xterm-addon-serialize.nix), and the walk reads `name` and
  # `dependencies`. The build is still what the GRAFT copies — `graftRoot`
  # below — so what pnpm installs and what kolu compiles are unchanged.
  pinSource = pin: "${sources.${pin}}";
  # Where a pin's member BYTES come from: its build when it has one, else its
  # source. Read only inside the graft derivations, never at eval.
  graftRoot = pin: "${builtPins.${pin} or sources.${pin}}";

  # WHICH pinned member lands WHERE in the build tree. A scoped member grafts
  # under its scope (`@odu/service-client` → `odu/service-client`), so one pin's
  # members share one generated root; an unscoped one keeps its own name, which
  # is where `osfacts-client` has always been. DERIVED from the name rather than
  # declared beside it: the name already says where it belongs, and a second
  # declaration is a second thing that can disagree with the member it names.
  graftPath =
    member:
    let
      scoped = builtins.match "@([^/]+)/(.+)" member;
    in
    if scoped == null then member else "${builtins.elemAt scoped 0}/${builtins.elemAt scoped 1}";

  # Workspace membership: package name → package directory, the ONE Nix-side
  # index of the pnpm workspace. Everything below derives from it — the build
  # `fileset`/`src`, and `identityInputs` (whose walk follows package.json
  # `dependencies` edges by NAME, so it needs the name→dir index to follow an
  # edge into a member's own package.json).
  #
  # INVARIANT: every workspace package with a `typecheck` script must be here.
  # packages/tests is intentionally absent: it has none (and no `name` either).
  #
  # The keys are ASSERTED against each package.json's `name` at eval (in
  # `mkWorkspaceClosure`), so a renamed package or a mis-keyed entry fails every
  # `nix eval` loudly instead of silently orphaning its dependency edges.
  rawMembers = {
    "@kolu/acp" = ../packages/acp;
    "@kolu/acp-harness" = ../packages/acp-harness;
    "@kolu/acp-claude" = ../packages/acp-claude;
    "@kolu/acp-client" = ../packages/acp-client;
    "@kolu/child" = ../packages/child;
    "@kolu/surface" = ../packages/surface;
    "@kolu/surface-map" = ../packages/surface-map;
    "@kolu/surface-cli" = ../packages/surface-cli;
    "@kolu/surface-mcp" = ../packages/surface-mcp;
    "@kolu/surface-remote" = ../packages/surface-remote;
    "@kolu/surface-app" = ../packages/surface-app;
    "@kolu/surface-daemon" = ../packages/surface-daemon;
    "@kolu/surface-daemon-supervisor" = ../packages/surface-daemon-supervisor;
    "@kolu/solid-pierre" = ../packages/solid-pierre;
    "@kolu/solid-markdown" = ../packages/solid-markdown;
    "@kolu/grammars" = ../packages/grammars;
    "@kolu/solid-pwa-install" = ../packages/solid-pwa-install;
    "@kolu/solid-retained" = ../packages/solid-retained;
    "@kolu/solid-fileview" = ../packages/solid-fileview;
    "@kolu/solid-browser" = ../packages/solid-browser;
    "@kolu/solid-statepip" = ../packages/solid-statepip;
    "@kolu/solid-dockrow" = ../packages/solid-dockrow;
    "@kolu/solid-logtail" = ../packages/solid-logtail;
    "@kolu/solid-test-setup" = ../packages/solid-test-setup;
    "kolu-common" = ../packages/common;
    "@kolu/daemon-test-gate" = ../packages/daemon-test-gate;
    "anyagent" = ../packages/integrations/anyagent;
    "anyforge" = ../packages/integrations/anyforge;
    "kolu-agents" = ../packages/integrations/agents;
    "kolu-antigravity" = ../packages/integrations/antigravity;
    "kolu-claude-code" = ../packages/integrations/claude-code;
    "kolu-codex" = ../packages/integrations/codex;
    "kolu-git" = ../packages/integrations/git;
    "kolu-github" = ../packages/integrations/github;
    "kolu-grok" = ../packages/integrations/grok;
    "kolu-io" = ../packages/integrations/io;
    "kolu-omp" = ../packages/integrations/omp;
    "kolu-opencode" = ../packages/integrations/opencode;
    "kolu-pi" = ../packages/integrations/pi;
    "kolu-pty" = ../packages/integrations/pty;
    "kolu-xyne" = ../packages/integrations/xyne;
    "@kolu/byte-units" = ../packages/byte-units;
    "nonempty" = ../packages/nonempty;
    "kolu-shared" = ../packages/shared;
    "terminal-snapshot" = ../packages/terminal-snapshot;
    "terminal-themes" = ../packages/terminal-themes;
    "@kolu/theme" = ../packages/theme;
    "memorable-names" = ../packages/memorable-names;
    "@kolu/terminal-vocab" = ../packages/terminal-vocab;
    "@kolu/agent-distro" = ../packages/agent-distro;
    "@kolu/terminal-protocol" = ../packages/terminal-protocol;
    "kaval" = ../packages/kaval;
    "kaval-tui" = ../packages/kaval-tui;
    "kolu-cli" = ../packages/kolu-cli;
    "kolu-conductor" = ../packages/conductor;
    "kolu-work" = ../packages/work;
    "kolu-mcp" = ../packages/kolu-mcp;
    "@kolu/padi" = ../packages/padi;
    "@kolu/padi-client" = ../packages/padi-client;
    "padi-tui" = ../packages/padi-tui;
    "@kolu/port-forward" = ../packages/port-forward;
    # NOT a path in this repo: the tool left at OSF5 and its client went with
    # it, so this member is the pinned source in the Nix store — declared in
    # `pinnedNames` above. `treeMembers` keeps it out of the repo-rooted
    # fileset, `src` grafts it into the build tree, and `identityInputs` hands
    # this store path to `mkDaemonIdentity` as a `pinnedSources` entry
    # (juspay/kolu#2094) rather than dropping it.
    "osfacts-client" = sources.osfacts + "/client-ts";
    # NOT paths in this repo either: odu pins kolu, so these three are grafted
    # from the `odu` pin by the same mechanism (see the graft note below).
    # `pinnedPins` names the pin, `graftPath` names where each lands
    # (`odu/service-client`, …), and `pnpm-workspace.yaml` lists those paths so a
    # bare `pnpm install` without the graft fails loudly.
    "@odu/service-client" = sources.odu + "/packages/service-client";
    "@odu/run-client" = sources.odu + "/packages/run-client";
    "@odu/run-history" = sources.odu + "/packages/run-history";
    # The same, from the `agent-distro` pin: its runtime tree, `src/`.
    "@juspay/agent-distro" = sources.agent-distro + "/src";
    # The same again, from the `corvu-next` pin: each package's directory. The
    # BYTES kolu compiles come from the pin's BUILD, but a member's dir is the
    # SOURCE one — see `pinSource` — and the graft swaps in the build.
    "@corvu-next/dialog" = pinSource "corvu-next" + "/packages/dialog";
    "@corvu-next/drawer" = pinSource "corvu-next" + "/packages/drawer";
    "@corvu-next/resizable" = pinSource "corvu-next" + "/packages/resizable";
    "@corvu-next/tooltip" = pinSource "corvu-next" + "/packages/tooltip";
    "@corvu-next/utils" = pinSource "corvu-next" + "/packages/utils";
    "@corvu-next/presence" = pinSource "corvu-next" + "/packages/solid-presence";
    "@corvu-next/dismissible" = pinSource "corvu-next" + "/packages/solid-dismissible";
    "@corvu-next/focus-trap" = pinSource "corvu-next" + "/packages/solid-focus-trap";
    "@corvu-next/prevent-scroll" = pinSource "corvu-next" + "/packages/solid-prevent-scroll";
    "@corvu-next/transition-size" = pinSource "corvu-next" + "/packages/solid-transition-size";
    # And from the `xterm-addon-serialize` pin: the addon's directory in the
    # fork's SOURCE; the graft swaps in the build, as for corvu-next.
    "@xterm/addon-serialize" = pinSource "xterm-addon-serialize" + "/addons/addon-serialize";
    "kolu-server" = ../packages/server;
    "kolu-client" = ../packages/client;
    "kolu-transcript-core" = ../packages/transcript-core;
    "kolu-transcript-html" = ../packages/transcript-html;
    "@kolu/artifact-sdk" = ../packages/artifact-sdk;
    "@kolu/serve-dir" = ../packages/serve-dir;
    "@kolu/heap-diag" = ../packages/heap-diag;
    "@kolu/detect" = ../packages/detect;
    "@kolu/html-escape" = ../packages/html-escape;
    "@kolu/shell-quote" = ../packages/shell-quote;
    "@kolu/url-shape" = ../packages/url-shape;
    "@kolu/log" = ../packages/log;
    "@kolu/xterm-kit" = ../packages/xterm-kit;
  };
  # member → { name = <npins pin>; revision; subdir; built? } for every pinned
  # member. `built = true` marks a member taken from the pin's BUILD
  # (`builtPins`): its `subdir` is the same path, but the bytes there are the
  # build's output, so grafting the pin's source at that path is not it.
  #
  # WHY A CONSUMER NEEDS IT. A pinned member is absent from the archive a
  # consumer fetches, so the consumer grafts it from ITS OWN pin — and then
  # compiles the result against packages copied from KOLU's. Two revisions of one
  # package in one `tsc`, and nothing holding them together: it typechecks right
  # up until a field moves. Consumers have been holding that pairing by hand,
  # one 63-line shell script per repo, each re-deriving kolu's revision by
  # jq-ing kolu's INTERNAL `npins/sources.json` — a file layout kolu never
  # promised to keep. The revision is a fact this tree knows, so it is emitted
  # into `consumer-closure.json` and checked at eval by `nix/consumer.nix`.
  #
  # READ BACK out of `members` and `sources` rather than re-spelled, so the graft
  # that supplies the BYTES and the revision a consumer is checked against can
  # never name two different things. `members`, not `rawMembers`: the doorstep in
  # `mkWorkspaceClosure` has already asserted this value is a string under the
  # store — the path-literal mistake its own note records — so the only thing
  # left for the assert below to say is the one thing it can say, "wrong pin".
  pinnedProvenance = lib.mapAttrs
    (member: pin:
      let
        root = pinSource pin;
        dir = members.${member};
      in
      assert lib.assertMsg (lib.hasPrefix "${root}/" dir) ''
        nix/workspace.nix: member '${member}' is declared in `pinnedPins` as coming from
        the `${pin}` pin, but its path '${dir}' is not under that pin's store path
        '${root}'. A pinned member's directory must be a subpath of the pin it names —
        otherwise the `subdir` every consumer is told to graft would be a lie.
      '';
      {
        name = pin;
        inherit (sources.${pin}) revision;
        subdir = lib.removePrefix "${root}/" dir;
      } // lib.optionalAttrs (builtPins ? ${pin}) { built = true; })
    pinnedPins;

  # Only members that are paths in THIS repo can ride a repo-rooted fileset; the
  # pins are grafted into the build tree by `src` below instead. Split off
  # `members` (not `rawMembers`) so building the source forces the doorstep
  # assertions too — an example flake that only wants `src`/`pnpmDeps` still
  # pays for a mis-keyed or wrongly-typed member at eval, not at runtime.
  treeMembers = removeAttrs members pinnedNames;

  fileset = lib.fileset.unions ([
    ../package.json
    ../pnpm-workspace.yaml
    ../pnpm-lock.yaml
    ../tsconfig.base.json
    # kolu's own agent plugin (at the repository root): the client reads
    # skills/*/SKILL.md at build time (packages/client/src/agents/pluginSkills.ts)
    # to name one in a tile tip.
    ../skills
  ] ++ lib.attrValues treeMembers);
  treeSrc = lib.fileset.toSource {
    root = ../.;
    inherit fileset;
  };

  # The PIN-GRAFTED members, materialized from their npins pins — NEVER
  # committed.
  #
  # SEVERAL FAMILIES, one mechanism. `osfacts-client` is the standing case: the tool
  # left the tree at OSF5 (juspay/osfacts) and its TypeScript client went with
  # it, but five kolu packages import it by name and a pnpm workspace member
  # must be a path inside the repo. The `@odu/*` trio is the same fact one
  # direction over: odu pins KOLU (it hydrates the `@kolu/surface*` stack out of
  # a content-addressed kolu pin — see its `bunfig.toml`), so kolu consuming
  # odu's own libraries can never be an npm dependency of them. `@corvu-next/*`
  # is a third-party library whose Solid 2.0.x support lives in a commit no
  # registry release carries; it is grafted from a BUILD of that commit
  # (`builtPins`), because its packages are consumed through `dist/`.
  # `@xterm/addon-serialize` is the same case again: xterm.js's screen-saving
  # addon with an OSC 8 hyperlink patch no release carries, built from a pinned
  # commit of a fork of xterm.js and consumed through its bundles in `lib/`.
  #
  # The two ways to close that without a second copy of the source both failed
  # on their own terms: a registry/tarball dependency needs a publish step
  # nobody wants to own, and pnpm's git-subdirectory dependency silently DROPS
  # its `#path:` fragment under `pnpm fetch` + `--offline` (kolu's hermetic
  # install), landing the whole upstream repo in node_modules with no
  # package.json at its root.
  #
  # So Nix supplies the source, which it already has: npins pins the repo, and
  # this grafts each member's directory into the build tree as an ordinary
  # workspace member. pnpm then sees a plain `workspace:*` link with nothing to
  # download — offline by construction. `just install` performs the same graft
  # for a working tree (see the justfile's `_materialize-pinned-members`), so
  # both paths read the same pinned bytes and neither has a checked-in copy to
  # drift from.
  #
  # Read back out of `pinnedProvenance` rather than re-spelling each pin
  # subpath: the graft and the provenance a consumer is checked against must
  # name the same member directory, and one binding is how that stays true.
  # The ROOT, though, is `graftRoot` — the pin's build when it has one — so
  # what lands in the tree is the bytes kolu compiles, while the eval-time
  # `members` dir stays inside the pin's source (see `pinSource`).
  graftedMembers = lib.mapAttrsToList
    (member: prov: {
      dest = graftPath member;
      src = "${graftRoot prov.name}/${prov.subdir}";
    })
    pinnedProvenance;
  src = pkgs.runCommand "kolu-source" { } (
    ''
      cp -r ${treeSrc} $out
      chmod -R u+w $out
    ''
    + lib.concatMapStrings (m: ''
      mkdir -p "$out/$(dirname ${m.dest})"
      cp -r ${m.src} "$out/${m.dest}"
      chmod -R u+w "$out/${m.dest}"
    '') graftedMembers
  );

  # THE SAME TREE, MANIFESTS ONLY — the source of the `kolu-deps` derivation
  # (default.nix), which holds the installed node_modules.
  #
  # WHY IT EXISTS. `kolu`'s source hash moves with every commit, so when the
  # installed dependency tree was part of that derivation every CI push sent
  # the whole tree to the cache again — a 312 MB store path (565 MB closure)
  # per push, and 13.9 GB of the `kolu-2.2.0` group in the production bucket.
  # Keyed on the manifests instead, those bytes are stored ONCE per lockfile
  # and a commit's worth of difference is the source it actually changed.
  #
  # So this fileset is exactly what `pnpm install --offline --frozen-lockfile`
  # READS and not one file more: the root manifest, the lockfile, the workspace
  # declaration, and every member's `package.json` (the pin-grafted members'
  # too, grafted below by the same mechanism `src` uses). Add a source file
  # here and the per-commit churn comes straight back.
  #
  # The member manifests are taken from `treeMembers` — the one membership
  # index — rather than a second glob over `../packages`, so a member that
  # joins the workspace joins this fileset with no edit. `fileFilter` keeps
  # nested manifests (a member's `example/` subflake has one, and pnpm's
  # `packages/**` makes it a member too), which is what today's whole-member
  # fileset already carries into `src`.
  depsFileset = lib.fileset.unions ([
    ../package.json
    ../pnpm-workspace.yaml
    ../pnpm-lock.yaml
  ] ++ lib.mapAttrsToList
    (_: dir: lib.fileset.fileFilter (f: f.name == "package.json") dir)
    treeMembers);
  depsTreeSrc = lib.fileset.toSource {
    root = ../.;
    fileset = depsFileset;
  };
  depsSrc = pkgs.runCommand "kolu-deps-source" { } (
    ''
      cp -r ${depsTreeSrc} $out
      chmod -R u+w $out
    ''
    + lib.concatMapStrings (m: ''
      mkdir -p "$out/${m.dest}"
      cp ${m.src}/package.json "$out/${m.dest}/package.json"
    '') graftedMembers
  );

  pnpmDeps = pkgs.fetchPnpmDeps {
    pname = "kolu";
    inherit version src;
    # The wrapped builder pnpm (nix/pnpm.nix): pins the package-manager major
    # — nixpkgs' unversioned pnpm alias advances independently, while this
    # workspace and lockfile use pnpm 10 semantics — and gives this fetcher's
    # `pnpm install` a reporter whose output survives into `nix log`.
    pnpm = pkgs.pnpm-build;
    # Platform-independent. `just ci::pnpm-hash-fresh` forces this fetcher to
    # re-execute so a changed lockfile cannot ride a stale binary-cache result.
    hash = "sha256-r4GdqiHz8dGSEkHN/6rkCAc7uGnA7ek+FYA+21uiOlQ=";
    fetcherVersion = 3;
  };
in
{
  inherit version src depsSrc fileset pnpmDeps identityInputs;

  # The manifest walk itself, answered by name. `depClosure` has a TS mirror —
  # `declaredDependencyClosure` in `@kolu/daemon-test-gate` — and one walk
  # spelled in two languages is one walk that drifts: the nix answer decides
  # daemon IDENTITY (a member missed here ships a rebuilt daemon under an
  # unchanged id) while the TS answer decides what a vendoring consumer pays
  # for, so a silent disagreement is wrong in both directions and visible in
  # neither. Exposing it lets `packages/tests/governance/closureWalk.ts` ask
  # both sides the same question and fail when they answer differently.
  closureNamesFor = entries: depClosure { inherit entries; };

  # The pin-grafted members, exposed for the same reason `closureNamesFor` is:
  # a TS reader needs this declaration, and the alternative was regex-parsing
  # this file's bytes. `packages/tests/governance/consumerClosure.ts` asks for
  # it through the `nix eval` route `closureWalk.ts` already uses, so the
  # declaration has one reader-facing spelling and a rename cannot silently
  # change what the emitter believes.
  #
  # `pinnedProvenance` carries what the emitter cannot see: which pin, at which
  # revision, from which subdirectory. A consumer is checked against that
  # revision at eval (`nix/consumer.nix`), which is what retires the per-consumer
  # shell script that used to hold the two pins in step.
  #
  # ONE reader-facing spelling, which is why `pinnedNames` is not beside it:
  # `builtins.attrNames pinnedProvenance` is the same set, and exporting both
  # made one declaration two exported facts — with only this one ever read. It
  # stays a local binding, for `treeMembers` and `mkWorkspaceClosure`.
  #
  # And PROVENANCE rather than `pinnedMembers`, because `@kolu/daemon-test-gate`
  # already means something else by that name (`{ name: absolute dir }`): two
  # differently-shaped things called `pinnedMembers`, both about pinned workspace
  # members, is the concept multiplication this file's headers hunt everywhere
  # else. The name here says what it carries that the other one does not.
  inherit pinnedProvenance;

  # The builds `pinnedProvenance` marks `built`, by pin name — what
  # `just install`'s `_materialize-pinned-members` realises to graft a working
  # tree from the same output this file grafts into the build tree.
  inherit builtPins;
}
