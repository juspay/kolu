# kolu's saatchi adapter — `nix run github:juspay/saatchi` runs `serve` below.
#
# env from saatchi: PORT (bind), HOME (already .saatchi/home), DATA (unused:
# kolu serves no data dir). The server's state and padi's state root are put
# under that HOME by name, so a capture never touches another kolu's state, and
# padi + kaval get their own sockets (both are keyed by the state root).
#
# This recipe runs in saatchi's BARE env, so it re-enters kolu's own toolchain
# (`nix develop`) before it starts anything.
#
# THE RUN TIE. saatchi ends what it started by killing this recipe's process
# group. The server is in that group; the padi and kaval it starts are not —
# they are detached on purpose, so a server restart keeps your terminals. So
# this shell names itself in KOLU_DAEMON_BIND_PID: the server, padi and kaval
# all end when this run does, however saatchi ends it. KOLU_KAVAL_SPAWN=detached
# is the e2e harness's spawn mode — padi starts kaval itself, never as a unit of
# a service manager that may not exist on the box, and never outside this run's
# reach.
serve:
    #!/usr/bin/env bash
    set -euo pipefail
    cd {{ justfile_directory() }}/..
    export KOLU_DAEMON_BIND_PID=$$ KOLU_KAVAL_SPAWN=detached
    export KOLU_STATE_DIR="$HOME/kolu" KOLU_PADI_STATE_DIR="$HOME/kolu/padi"
    exec nix develop --accept-flake-config --command bash -c 'just install && pnpm --filter kolu-client build && exec scripts/kolu-source-wrapper.sh web --allow-nix-shell-with-env-whitelist default --port "$PORT"'
