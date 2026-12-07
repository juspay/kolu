---
name: dev-server
description: >-
  Launch the kolu dev server on two RANDOM free ports so it never collides with
  the running production `kolu.service`, remember the ports for the rest of the
  session, and tear down only the dev instance. Load before running the app
  locally — for evidence capture, driving a live kolu with the chrome-devtools
  MCP, or any `just dev` you'd otherwise run by hand. Triggers on "run kolu
  locally", "launch the dev server", "boot kolu", "drive a live kolu", "start the
  app to screenshot it", or before pointing chrome-devtools at a local kolu.
---

# dev-server — launch kolu locally without touching production

A long-running production kolu (`kolu.service`, systemd `--user`) listens on the
**fixed default ports** `7681`/`5173`. An agent that runs `just dev` (or
`just dev 7681 5173`) binds those same ports and **disrupts production** — this
happened on [#1109](https://github.com/juspay/kolu/issues/1109). Never bind the
defaults; never touch the systemd unit. This skill is the canonical "run the app
locally" path so that can't recur.

## 0. First decide local vs. pu — production lives on this machine

Disrupting production is **not only a port collision.** A second incident: an
agent ran `just dev-auto` repeatedly (each forks a node server + a kaval daemon)
plus nix builds, all on the user's machine *while production kolu and other
agents were live* — the pile-up drove the **OOM-killer to `SIGKILL` production**
(`status=9/KILL`). Random ports kept it off production's *ports*; nothing kept it
off production's *RAM*. The user's standing rule after that: **"always run on pu,
nothing locally."**

A third incident proved the threat isn't just `just dev`/`dev-auto`: an agent
reached for `just build` (`nix build`) to test the **production binary**
"deterministically," reasoning it was *safer* than the flaky dev server. But the
built `result/bin/kolu` **ignores `KOLU_STATE_DIR`** and binds the **production
state dir** `~/.config/kolu` + the production kaval socket ([#1414](https://github.com/juspay/kolu/issues/1414)) —
a worse collision than ports/RAM, sharing *state* with live `kolu.service`. It
left a stray instance alive on production's socket. So: **the built binary
(`just build` → `result/bin/kolu`) is a forbidden local route too** — never run a
production build locally beside a live kolu; it goes on a pu box like everything
else. "Production-faithful" is not "production-safe"; faithfulness is exactly why
it collides.

So before launching anything, decide where it runs:

- **Run on a `pu` box (the default for an implementer run)** whenever production
  kolu is live on this machine — i.e. any time `systemctl --user is-active kolu`
  is `active`. Builds, the dev server, and evidence capture all go on a fresh pu
  box (see the **pu** and **evidence** skills): the box has its own RAM and
  loopback, so a local OOM can't reach production. **Never** loop `just dev-auto`
  + nix builds locally next to a live production kolu — and **never run the built
  `result/bin/kolu` locally** either (it grabs the production state dir + kaval
  socket; isolating ports is not enough).
- **Run locally only** when production is **not** running here (`is-active` →
  `inactive`/`failed`), or the user has explicitly OK'd local execution this
  session. Then the rest of this skill (random ports, scoped teardown) applies.

When in doubt, prefer pu — a clean CI-like box never touches the user's machine.

## 1. Launch on two random free ports — always `just dev-auto`

```sh
mkdir -p .dev-server
nohup just dev-auto > .dev-server/dev.log 2>&1 &
echo $! > .dev-server/dev.pid   # the ONE pid of this run — §5 stops it
```

`dev-auto` picks **two unique free ports** (backend + frontend), exports them,
and prints the resolved URLs before forking server + client with HMR:

```
→ server http://localhost:<SERVER_PORT>
→ client http://localhost:<CLIENT_PORT>
```

**Never** run `just dev` with the fixed defaults, and **never** pass the production
ports positionally (`just dev 7681 5173`). `dev-auto` is the only launch command.
It runs in the background and stays up serving with hot reload.

**The recorded pid is the whole run.** `just dev` ties everything it starts to
itself — the server (across every hot reload), the client, and the padi + kaval
the server starts, with the shells they hold — so stopping that one pid ends all
of it (§5). There is no other pid to record or find.

## 2. Remember both ports — persist, don't re-grep

Parse the two URLs once and persist them to a per-worktree scratch file so every
later tool call (and chrome-devtools) reaches the right URL without re-grepping
logs or guessing:

```sh
server_url=$(grep -oE '→ server (http://[^ ]+)' .dev-server/dev.log | awk '{print $3}')
client_url=$(grep -oE '→ client (http://[^ ]+)' .dev-server/dev.log | awk '{print $3}')
jq -n --arg s "$server_url" --arg c "$client_url" \
  '{server:$s, client:$c}' > .dev-server/ports.json   # gitignored, per-worktree
```

`.dev-server/` is gitignored, so the
scratch never shows up in a diff. Read `.dev-server/ports.json` whenever you need
the URL again — single source of truth for the session.

## 3. Learn production's ports — read-only, to steer clear

Inspect the running unit purely to confirm which ports/PID to **avoid**. Never
mutate it:

```sh
systemctl --user status kolu --no-pager   # production's PID + state (read-only)
ss -ltnp | grep -i kolu                    # which ports production holds
```

**Never** `start` / `stop` / `restart` / `kill` the `kolu.service` unit or its
nix-store process. You only read its state — `dev-auto`'s random ports already
keep you off it.

## 4. Hand chrome-devtools the remembered client URL

```sh
client_url=$(jq -r .client .dev-server/ports.json)
```

`navigate_page` the chrome-devtools MCP to `$client_url` — never to `:5173`.
This is the local path the evidence skill's "drive a state live" step (§A2) uses
for a state no e2e scenario reaches.

## 5. Tear down: stop the one pid you recorded

```sh
kill "$(cat .dev-server/dev.pid)"   # SIGTERM — never -9
rm -f .dev-server/dev.pid .dev-server/ports.json
```

That ends the whole run: the recipe passes the stop down and ends its own
process group (server, client, the hot-reload wrappers), and the padi + kaval it
started end with it through the run tie within a couple of seconds. Nothing else
to look up — no listening-port lookup, no padi/kaval pid files, no `dev-clean`.

- **SIGTERM, never `kill -9`.** A `kill -9` cannot be caught or passed on: it
  ends the one `just` you recorded and nothing below it hears, so the run keeps
  running with no handle left to stop it.
- **Kill ONLY the exact pid recorded at launch.** Didn't record it? Leave the
  process, and report it.
- **NO pattern selection of processes, in ANY form.** `pkill -f`,
  `pgrep | kill`, and a hand-rolled `ps | grep | kill` are the same banned
  class — as is matching by marker, substring, socket path, or store path.
  The hand-rolled variant is not a loophole: one such marker,
  `kaval-<digest>/pty-host`, matched **every** kaval on the box and killed
  production — every PTY died (2026-07-12). A stray the pid file missed is
  **reported** (pid + args), never hunted.

**A cleanup kill that returns non-zero (e.g. exit 144 — `SIGKILL`+128, you killed
your own process group) or visibly kills your own shell means you mismatched the
target: STOP.** Do not "retry" it or run a broader pattern — re-check which PID you
hit (`ps -p "$PID" -o pid,uptime,args`); a long uptime / low PID is production, not
your seconds-old spawn. Re-running a substring kill after the first failure is how
the production-kaval kill compounded.

## Acceptance (verify before declaring the app launched / torn down)

- **Local was the right venue at all** — production kolu was `inactive` (or the
  user OK'd local). If production is live here, heavy work belonged on a pu box
  (§0); a single throwaway local launch is one thing, but **never** a loop of
  `dev-auto` + builds beside it.
- Two **random** ports, both remembered in `.dev-server/ports.json` and reused
  across the session (no re-grepping, no guessing).
- Production `kolu.service` **provably untouched** — `systemctl --user status
  kolu` shows the same PID **and uptime** before and after your run (a changed
  uptime means it restarted — an OOM kill counts as touching it, even if no
  command of yours named it).
- Teardown stopped **only** the recorded pid, and the run ended with it;
  production keeps running.
