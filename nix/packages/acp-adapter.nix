# CLAUDE CODE'S ACP ADAPTER, PINNED — and no Claude Code inside it.
#
# kolu-server hosts ONE Claude conversation over the Agent Client Protocol,
# whose hands are the whole fleet, and it has to be able to START one on a
# machine it was merely `nix copy`-ed to: no npm, no `npx`, no network, no
# version that differs from the one this build was proven against. So the
# adapter is a derivation like any other.
#
# IT RUNS NOTHING ALONE. This package is the adapter and the protocol it
# speaks — node, the patched npm package, ripgrep, procps — and carries no
# Claude Code at all. Whoever starts it says which `claude` it drives, in
# `CLAUDE_CODE_EXECUTABLE`, and that value must be an ABSOLUTE PATH TO A
# REGULAR FILE WITH THE EXECUTE BIT. Anything else — unset, empty, a relative
# path, a directory, a file that is not executable — gets one sentence on
# stderr and exit 78 before node runs. `driving "<path to claude>"` is the
# build-time way to say it: this adapter plus that one `claude`, fixed with
# `--set`, which is what kolu's `KOLU_ACP_AGENT` names.
#
# The shared mechanism is `nix/npm-adapter.nix` — one derivation per adapter
# from its own npm shim, with `patch -p1 -F0` over `patches/`.
#
# WHAT IS SHARED, AND WHAT IS THIS FILE'S. The shim, the two patches, and the
# package/entry/bin names are facts about WHICH adapter is pinned, so they live
# with the agent — `packages/acp-claude/adapter/default.nix` — and are read
# there rather than copied.
#
# ANOTHER REPOSITORY IMPORTS THIS FILE BY PATH. That consumer `callPackage`s it
# with its own nixpkgs and names its own `claude` through `driving`, so the
# arguments here stay `pkgs` and the leaf tools; moving the file, renaming it,
# or requiring another argument breaks that consumer's eval, which is the loud
# failure a shared file wants.
{ pkgs, lib, ripgrep, procps }:
let
  npmAdapter = import ../npm-adapter.nix { inherit pkgs; };

  adapter = import ../../packages/acp-claude/adapter;

  # THE VARIABLE'S NAME, BOUND ONCE: the adapter's own lookup reads it before
  # the SDK's, and both the refusal below and `driving` must spell it the same
  # way or the pair would disagree about what was supplied.
  cliVariable = "CLAUDE_CODE_EXECUTABLE";

  # SAID BEFORE NODE STARTS. A missing or unusable CLI must not surface as an
  # ACP session that fails once someone tries to talk to it — and least of all
  # in the SDK's own words, which advise reinstalling an npm package that is
  # not how this adapter is delivered. A directory passes `-x`, and a relative
  # path is resolved where the adapter happens to start rather than where the
  # `claude` is, so both are refused here too.
  refusal = ''
    value="''${${cliVariable}:-}"
    if [ -z "$value" ]; then
      echo "claude-agent-acp: this adapter carries no Claude Code; whoever starts it sets ${cliVariable} to an absolute path to the claude it drives" >&2
      exit 78
    fi
    case "$value" in
      /*) ;;
      *)
        echo "claude-agent-acp: ${cliVariable} is not an absolute path: $value" >&2
        exit 78
        ;;
    esac
    if [ ! -f "$value" ] || [ ! -x "$value" ]; then
      echo "claude-agent-acp: ${cliVariable} is not an executable file: $value" >&2
      exit 78
    fi
  '';

  # Remove every per-platform CLI the SDK installed as an optional dependency.
  # The SDK package itself has no suffix (`claude-agent-sdk`) and stays; these
  # carry a compiled `claude` and must not be left behind to stand in silence.
  mods = "$out/lib/node_modules/${adapter.shimName}/node_modules";
  dropBundledClis = ''
    removed=""
    for candidate in ${mods}/@anthropic-ai/claude-agent-sdk-*; do
      [ -e "$candidate" ] || continue
      removed="$candidate"
      rm -rf "$candidate"
    done
    if [ -z "$removed" ]; then
      echo "FAIL: no @anthropic-ai/claude-agent-sdk-* package was installed; this adapter is supposed to carry none, and the build must notice a pin that stops shipping one rather than skipping the removal" >&2
      exit 1
    fi
    if find "$out" -type f -name claude | grep -q .; then
      echo "FAIL: a regular file named \`claude\` remains under \$out:" >&2
      find "$out" -type f -name claude >&2
      exit 1
    fi
  '';

  # Prove the refusal, from the wrapper a person runs, without a `claude`.
  proveRefusal = ''
    touch "$TMPDIR/not-an-executable"
    mkdir "$TMPDIR/a-directory"
    mkdir "$TMPDIR/relative-cwd"
    printf '#!/bin/sh\nexit 0\n' > "$TMPDIR/relative-cwd/claude"
    chmod +x "$TMPDIR/relative-cwd/claude"
    refuse() {
      expected="$1"
      shift
      set +e
      message=$("$@" 2>&1 >/dev/null)
      status=$?
      set -e
      if [ "$status" -ne 78 ]; then
        echo "FAIL: the wrapper exited $status for $expected, expected 78" >&2
        exit 1
      fi
      case "$message" in
        *"$expected"*)
          ;;
        *)
          echo "FAIL: the refusal does not name $expected: $message" >&2
          exit 1
          ;;
      esac
    }
    refuse ${cliVariable} env -i "$out/bin/claude-agent-acp"
    refuse "$TMPDIR/not-an-executable" env -i ${cliVariable}="$TMPDIR/not-an-executable" "$out/bin/claude-agent-acp"
    refuse "$TMPDIR/a-directory" env -i ${cliVariable}="$TMPDIR/a-directory" "$out/bin/claude-agent-acp"
    refuse "./claude" env -i ${cliVariable}=./claude ${pkgs.bash}/bin/sh -c 'cd "$1" && exec "$2"' sh "$TMPDIR/relative-cwd" "$out/bin/claude-agent-acp"
  '';

  bare = npmAdapter (adapter // {
    name = "kolu-acp-claude";
    # Node is pinned; nothing here resolves off PATH. The rest is what nixpkgs'
    # claude-code sets: no self-update (this closure is immutable), and the
    # ripgrep buried in the bun archive cannot be patched, so hand it the one
    # from the store. The CLI itself is NOT set here — that is `driving`'s or
    # the spawner's to say.
    env = [
      "--set DISABLE_AUTOUPDATER 1"
      "--set DISABLE_INSTALLATION_CHECKS 1"
      "--set USE_BUILTIN_RIPGREP 0"
      ''--prefix PATH : "${lib.makeBinPath [ ripgrep procps ]}"''
      "--run ${lib.escapeShellArg refusal}"
    ];
    postInstall = dropBundledClis + proveRefusal;
  });
in
bare.overrideAttrs (finalAttrs: old: {
  passthru = (old.passthru or { }) // {
    # THE PAIR, AT BUILD TIME: this adapter with exactly one `claude`, fixed so
    # nothing ambient can swap it. The build runs the CLI through the adapter's
    # own lookup, so a `claude` this adapter cannot start fails here rather than
    # on the first conversation someone opens.
    #
    # `finalAttrs.finalPackage`, not `bare`: an adapter changed with
    # `overrideAttrs` must hand back a pair around the changed one, or another
    # repository building on this file would silently wrap the old store path.
    driving = claude:
      pkgs.runCommand "${finalAttrs.finalPackage.name}-driving" { nativeBuildInputs = [ pkgs.makeWrapper ]; } ''
        mkdir -p $out/bin
        makeWrapper ${finalAttrs.finalPackage}/bin/claude-agent-acp $out/bin/claude-agent-acp \
          --set ${cliVariable} ${lib.escapeShellArg claude}
        HOME=$TMPDIR $out/bin/claude-agent-acp --cli --version
      '';
  };
})
