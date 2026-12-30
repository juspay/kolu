# Shared env vars consumed by the kolu build, the devShell, and the wrapper.
# KOLU_COMMIT_HASH excluded — it busts the derivation cache on every commit.
# The build uses a placeholder; koluClientDist stamps the real hash afterwards.
#
# Where possible, pass derivation references directly instead of
# "${drv}/subpath" string interpolation — this defers store path
# resolution from Nix eval time to realization time (~350ms savings).
{ pkgs }:
let
  sources = import ../npins;
  blood = sources.blood { inherit pkgs; };
  rhaiLsp = sources.rhai-lsp { inherit pkgs; };
  # Every TextMate grammar kolu adds to the set Shiki bundles, as one directory
  # of `<id>.tmLanguage.json` files. Each comes from its upstream repository at
  # an npins pin, so no copy lives in this tree. `@kolu/grammars` is the only
  # reader; a new language is one `cp` line here.
  grammars = pkgs.runCommand "kolu-grammars" { } ''
    mkdir $out
    cp ${blood}/editors/textmate/blood.tmLanguage.json $out/blood.tmLanguage.json
    cp ${rhaiLsp}/editors/vscode/syntax/rhai.tmLanguage.json $out/rhai.tmLanguage.json
  '';
  # ONE definition — same store path as `nix build .#osfacts`. The tool lives
  # in its own repo now (juspay/osfacts, OSF5); npins pins it, and its
  # default.nix still takes `{ pkgs }`, so kolu's pin builds it.
  osfacts = import sources.osfacts { inherit pkgs; };
in
{
  KOLU_FONTS_DIR = pkgs.kolu-fonts;
  # The daemon-side font set — the outline faces @resvg/resvg-wasm loads to
  # rasterise a terminal screen to PNG (packages/terminal-snapshot/src/pngFonts.ts,
  # `fontDir()` throws when this is unset). Same footing as KOLU_GH_BIN/
  # KOLU_OSFACTS_BIN: a required absolute path baked by Nix, present in the
  # packaged wrappers AND the dev shell, with no PATH search and no bundled
  # fallback in the reader — a screenshot drawn in a substitute face would look
  # plausible and be wrong.
  KOLU_SNAPSHOT_FONTS_DIR = pkgs.kolu-snapshot-fonts;
  # The grammar directory above. Vite and Vitest alias `kolu-grammars` to it
  # (`@kolu/grammars/vite`), so each grammar stays a lazy chunk.
  KOLU_GRAMMARS_DIR = grammars;
  # Pinned gh binary — padi's PR sensor consumes this directly. Required, not
  # optional: the GitHub provider throws if unset. Set here so both the
  # packaged wrappers (default.nix) and the dev shell (shell.nix) pick it up
  # via `koluEnv`. The wrappers bake it with `--set-default` so the e2e lane's
  # scripted `gh` reaches padi through kolu-server (see `daemonEnv`).
  KOLU_GH_BIN = "${pkgs.gh}/bin/gh";
  # osfacts — the single OS process/socket fact sampler padi's port scan spawns
  # (OSF2). Same footing as `KOLU_GH_BIN`: a required absolute path baked by Nix,
  # present in the packaged wrappers AND the dev shell, with no PATH fallback in
  # the reader. Lives here rather than only in default.nix because
  # `ports/scan.live.test.ts` runs under bare vitest and never sees the padi
  # wrapper — the drift that made every live test throw when the bake was
  # wrapper-only.
  KOLU_OSFACTS_BIN = "${osfacts}/bin/osfacts";
  # THE CONDUCTOR'S AGENT (nix/overlay.nix) — the binary kolu-server spawns for
  # THE conductor conversation (one, covering every host). It is the ACP
  # adapter paired, in the build, with the floor's `claude`: the adapter alone
  # carries no Claude Code and refuses to start. Same footing as KOLU_GH_BIN /
  # KOLU_OSFACTS_BIN: a required absolute path baked by Nix, with no PATH search
  # and no `npx` fallback — a conductor that resolved some ambient agent would
  # speak a protocol version this build never proved. The wrapper a person runs
  # (`default`'s `mkKoluWrapper` floor arm) bakes this value too, which is what
  # pulls the pair into kolu-server's closure. A REMOTE host no longer carries
  # it: padi hosts no conversation, so the agent left padi's closure with the
  # hosting.
  KOLU_ACP_AGENT = "${pkgs.kolu-conductor-agent}/bin/claude-agent-acp";
}
