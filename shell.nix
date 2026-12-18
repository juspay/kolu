# Dev shell — shared by `nix develop` (via flake.nix) and `nix-shell`.
#
# Imports env.nix directly instead of going through default.nix, which also
# defines pnpmDeps/kolu build derivations that are unnecessary for the shell.
#
# Playwright is NOT included here — it adds ~600ms to nix develop cold start.
# flake.nix exposes devShells.e2e for e2e tests: `nix develop .#e2e`.
{ pkgs ? import ./nix/nixpkgs.nix { } }:
let
  koluEnv = import ./nix/env.nix { inherit pkgs; };
  sources = import ./npins;
in
pkgs.mkShell {
  name = "kolu-shell";

  env = koluEnv // {
    KOLU_COMMIT_HASH = "dev";
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
    # agent-distro's source at kolu's pin, for the unit lane only: the
    # client's `agents/skillInvocation.test.ts` walks every built-in profile's
    # harnesses off it, so a pin bump that brings a new harness fails CI
    # rather than a tile.
    KOLU_AGENT_DISTRO_SRC = "${sources.agent-distro}";
    # The pinned ACP adapter ALONE — no `claude`, and it refuses to start
    # without one — for the tests that read the packaged adapter itself, and
    # choose its CLI where they start it, to keep a real sign-in out of the
    # suite:
    # `packages/integrations/agents/src/adapterSignIn.test.ts` starts the
    # packaged adapter with a recording stand-in as `CLAUDE_CODE_EXECUTABLE` and
    # proves the login the adapter advertises reaches it,
    # `adapterSessionList.test.ts` beside it reads the patched `session/list`,
    # and `adapterAskForm.test.ts` reads the packaged `AskUserQuestion` form
    # (each "Other" box's question, each option's preview).
    # Nothing in production reads this: kolu-server spawns the pair,
    # `KOLU_ACP_AGENT`.
    KOLU_ACP_ADAPTER = "${pkgs.kolu-acp-adapter}/bin/claude-agent-acp";
  };

  shellHook = ''
    if root=$(git rev-parse --show-toplevel 2>/dev/null); then
      ln -sfn "$KOLU_FONTS_DIR" "$root/packages/client/public/fonts"
    fi
  '';

  packages = with pkgs; [
    just
    jq # used by ci/lib.just recipes
    nodejs
    pnpm_10_latest # see nix/pnpm.nix for why not pnpm_10
    tsx
    nixpkgs-fmt
    # Biome from nixpkgs — single toolchain source, avoids per-platform Rust
    # binary fetches via pnpm postinstall. Version drift between this and
    # biome.jsonc's $schema URL is tolerable for IDE auto-complete (#885).
    biome
    # d2 renders architectural diagrams in Atlas notes (docs/atlas,
    # frozen) to self-contained inline SVG at build time, via the local
    # `D2.astro` component. Pinned through nixpkgs so output is
    # byte-deterministic and the build stays host-independent.
    d2
    # prettier is provided by pnpm (same version) — no need for a nix copy.
    # Use `pnpm exec prettier` or ensure `just install` has been run.
    # node-gyp toolchain — required by `pnpm install` to recompile node-pty
    # after applying patches/node-pty@1.1.0.patch (the patched install
    # script forces node-gyp rebuild). The build derivation already lists
    # these in nativeBuildInputs; the dev shell needs them so `just install`
    # works outside the nix build.
    python3
    node-gyp
    pkg-config
  ];
}
