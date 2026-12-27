# Adds kolu's leaf packages to nixpkgs so callPackage can auto-inject them.
# kolu itself and the wrapper stay outside the overlay because they need
# per-invocation args (commitHash) that don't belong in pkgs.
final: _prev:
{
  kolu-fonts = final.callPackage ./packages/fonts { };
  # The daemon-side font set: the outline faces the terminal-snapshot PNG
  # rasteriser loads. A sibling of kolu-fonts in the SAME directory — see
  # ./packages/fonts/snapshot.nix for why it is not a second output of it.
  kolu-snapshot-fonts = final.callPackage ./packages/fonts/snapshot.nix { };
  # The pnpm every Nix builder must run (reporter wrapped). See ./pnpm.nix.
  pnpm-build = final.callPackage ./pnpm.nix { };
  # agent-distro's own package — THE FLOOR, the coding agents a kolu terminal
  # runs. Named here, from its one definition (../packages/agent-distro/
  # package.nix), because the Conductor's agent below drives its `claude`: an
  # overlay attribute is the only way to hand it over that does not import
  # ../packages/agent-distro/default.nix, whose `readListing` runs through
  # kolu's own build derivation and back to this very attribute set.
  agent-distro = final.callPackage ../packages/agent-distro/package.nix {
    src = (import ../npins).agent-distro;
  };
  # Claude Code's ACP adapter, pinned — the adapter kolu-server's conductor
  # speaks through. It carries no Claude Code: whoever starts it names the
  # `claude` it drives, and started without one it refuses. A product that
  # learns its `claude` at run time spawns this and sets
  # CLAUDE_CODE_EXECUTABLE itself; kolu pairs the two in the build, below.
  # See ./packages/acp-adapter.nix.
  kolu-acp-adapter = final.callPackage ./packages/acp-adapter.nix { };
  # THE CONDUCTOR'S AGENT: that adapter driving the floor's `claude` — the
  # Claude Code kolu ships with its terminals. One store path, complete on
  # its own, because the adapter refuses to start without a CLI and this is
  # where kolu says which one. `nix/env.nix` reads it into `koluEnv` as
  # KOLU_ACP_AGENT, so the build, the devShell and the wrapper a person runs
  # name ONE path.
  kolu-conductor-agent =
    final.kolu-acp-adapter.driving "${final.agent-distro}/bin/claude";
  # corvu-next's ten packages, BUILT from its npins pin — the graft consumed as
  # build output rather than source. See ./packages/corvu-next.nix;
  # nix/workspace.nix grafts its package directories as workspace members.
  corvu-next = final.callPackage ./packages/corvu-next.nix {
    src = (import ../npins).corvu-next;
  };
  # xterm.js's screen-saving addon with OSC 8 hyperlinks, BUILT from its npins
  # pin (a commit of a fork of xterm.js). See ./packages/xterm-addon-serialize.nix;
  # nix/workspace.nix grafts it as a workspace member.
  xterm-addon-serialize = final.callPackage ./packages/xterm-addon-serialize.nix {
    src = (import ../npins).xterm-addon-serialize;
  };
}
