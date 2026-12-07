import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import {
  ANSWERED_DEVICE_QUERIES,
  HOST_ANSWERED_DEVICE_QUERIES,
  isTerminalQueryResponse,
  type ProgramStatusRecord,
  SILENT_DEVICE_QUERIES,
} from "@kolu/terminal-protocol";
import { describeDaemon } from "@kolu/daemon-test-gate";
import { Effect, type Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPtyHost,
  foregroundNameFromArgv,
  getScreenText,
  HEADLESS_TERM_ID,
  isDynamicLoader,
  type PtyHost,
  type PtyId,
  readProcCmdline,
  resolveScreenExtent,
} from "./ptyHost.ts";
import {
  boundScreenCells,
  SCREEN_CELLS_MAX_CELLS,
  SCREEN_CELLS_MAX_ROWS,
} from "./ptyHostSurface.ts";
import { silentLogger as silentLog } from "@kolu/log/loggerStubs.testutil";
import { runScopedSync, subscribeFrames } from "./streamFrame.testlib.ts";

// @xterm packages ship CJS only — same interop as ptyHost.ts.
const require = createRequire(import.meta.url);
const { Terminal } =
  require("@xterm/headless") as typeof import("@xterm/headless");
const { SerializeAddon } =
  require("@xterm/addon-serialize") as typeof import("@xterm/addon-serialize");

/** Write data to a terminal and wait for it to be processed. */
function writeAndFlush(
  term: InstanceType<typeof Terminal>,
  data: string,
): Promise<void> {
  return new Promise((resolve) => term.write(data, resolve));
}

describe("getScreenText", () => {
  function createTerminal(
    opts: { cols?: number; rows?: number } = {},
  ): InstanceType<typeof Terminal> {
    return new Terminal({
      cols: opts.cols ?? 80,
      rows: opts.rows ?? 24,
      allowProposedApi: true,
    });
  }

  it("returns empty lines for a fresh terminal", () => {
    const term = createTerminal({ rows: 3 });
    const text = getScreenText(term.buffer.active);
    expect(text.trim()).toBe("");
    term.dispose();
  });

  it("returns written text", async () => {
    const term = createTerminal();
    await writeAndFlush(term, "hello world\r\nsecond line\r\n");
    const text = getScreenText(term.buffer.active);
    expect(text).toContain("hello world");
    expect(text).toContain("second line");
    term.dispose();
  });

  it("respects startLine and endLine range", async () => {
    const term = createTerminal({ rows: 10 });
    await writeAndFlush(term, "line0\r\nline1\r\nline2\r\nline3\r\n");
    const text = getScreenText(term.buffer.active, 1, 3);
    const lines = text.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("line1");
    expect(lines[1]).toContain("line2");
    term.dispose();
  });

  it("clamps out-of-bounds range", async () => {
    const term = createTerminal({ rows: 5 });
    await writeAndFlush(term, "only line\r\n");
    const text = getScreenText(term.buffer.active, -5, 1000);
    expect(text).toContain("only line");
    term.dispose();
  });
});

// The bound-picking these two used to exercise through `getScreenText`'s
// `tailLines` parameter now lives in `resolveScreenExtent`, which is where
// BOTH screen reads — the text one and the attributed-cell one — ask what a
// slice means. Testing it directly is testing the thing that decides.
describe("resolveScreenExtent", () => {
  it("resolves a tail to the last N lines of the buffer", () => {
    expect(resolveScreenExtent(100, 24, { kind: "tail", lines: 2 })).toEqual({
      start: 98,
      end: 100,
    });
  });

  it("clamps a tail larger than the buffer to the whole buffer", () => {
    expect(resolveScreenExtent(4, 24, { kind: "tail", lines: 1000 })).toEqual({
      start: 0,
      end: 4,
    });
  });

  it("resolves a viewport to a tail of the live grid's own height", () => {
    // The one bound a caller cannot compute: only the host knows how tall the
    // PTY currently is.
    expect(resolveScreenExtent(100, 24, { kind: "viewport" })).toEqual({
      start: 76,
      end: 100,
    });
  });

  it("resolves an absent extent, and an explicit `full`, to the whole buffer", () => {
    expect(resolveScreenExtent(100, 24)).toEqual({ start: 0, end: 100 });
    expect(resolveScreenExtent(100, 24, { kind: "full" })).toEqual({
      start: 0,
      end: 100,
    });
  });

  it("clamps an out-of-bounds range rather than reading past the buffer", () => {
    expect(
      resolveScreenExtent(10, 24, {
        kind: "range",
        startLine: -5,
        endLine: 1000,
      }),
    ).toEqual({ start: 0, end: 10 });
  });
});

describe("boundScreenCells", () => {
  it("leaves an ordinary screen alone — the cap is a ceiling, not a resize", () => {
    expect(boundScreenCells(24, 80)).toEqual({ rows: 24, cols: 80 });
    expect(boundScreenCells(50, 120)).toEqual({ rows: 50, cols: 120 });
  });

  it("trims rows to the row cap — the axis a caller can name", () => {
    expect(boundScreenCells(2000, 80)).toEqual({
      rows: SCREEN_CELLS_MAX_ROWS,
      cols: 80,
    });
  });

  it("trims COLUMNS to hold the area, which the row cap alone never did", () => {
    // The hole this closes: 200 rows was legal at any width, and `resize`
    // takes whatever the ioctl accepts. A 200x1000 read is 200,000 cells — one
    // `<text>` element each — which is the multi-second stall the row cap was
    // built to remove, arriving on the other axis.
    const wide = boundScreenCells(200, 1000);
    expect(wide.rows).toBe(200);
    expect(wide.rows * wide.cols).toBeLessThanOrEqual(SCREEN_CELLS_MAX_CELLS);
    expect(wide).toEqual({ rows: 200, cols: 130 });
  });

  it("lets the two axes trade — a wide terminal keeps its width at fewer rows", () => {
    expect(boundScreenCells(80, 300)).toEqual({ rows: 80, cols: 300 });
    expect(boundScreenCells(2000, 300).cols).toBe(130);
  });

  it("keeps the full width of an empty read rather than dividing by no rows", () => {
    // A zero-column grid is not a grid: the wire schema refuses one, and every
    // cell of it would be out of bounds for the renderer.
    expect(boundScreenCells(0, 200)).toEqual({ rows: 0, cols: 200 });
  });
});

// ── Loader-wrapped foreground names (nixpkgs `makeCWrapper`) ────────────
//
// A nixpkgs-wrapped binary runs as `ld-linux… --argv0 … <binary>`, so node-pty
// reports the loader as the foreground `argv[0]` basename. These pin the two
// halves of the normalization kaval applies at its single producer
// (`readForeground`): the pure argv parse, and the `/proc` read it feeds on.

describe("foregroundNameFromArgv", () => {
  const cases: {
    name: string;
    argv: string[];
    expected: string | undefined;
  }[] = [
    {
      name: "glibc loader, program only",
      argv: ["ld-linux-x86-64.so.2", "/nix/store/x/libexec/opencode"],
      expected: "/nix/store/x/libexec/opencode",
    },
    {
      name: "glibc loader reached by its full store path",
      argv: [
        "/nix/store/g/lib/ld-linux-x86-64.so.2",
        "/nix/store/x/libexec/opencode",
      ],
      expected: "/nix/store/x/libexec/opencode",
    },
    {
      name: "glibc loader with --argv0 and --library-path",
      argv: [
        "ld-linux-x86-64.so.2",
        "--argv0",
        "opencode",
        "--library-path",
        "/a",
        "/nix/store/x/libexec/opencode",
      ],
      expected: "/nix/store/x/libexec/opencode",
    },
    {
      name: "musl loader",
      argv: ["ld-musl-x86_64.so.1", "/nix/store/x/libexec/opencode"],
      expected: "/nix/store/x/libexec/opencode",
    },
    {
      name: "bare ld.so",
      argv: ["ld.so", "/nix/store/x/libexec/opencode"],
      expected: "/nix/store/x/libexec/opencode",
    },
    {
      name: "non-loader argv[0] is left alone",
      argv: ["opencode", "--model", "x"],
      expected: undefined,
    },
    {
      name: "loader with no program",
      argv: ["ld-linux-x86-64.so.2"],
      expected: undefined,
    },
    {
      name: "loader with only bare flags",
      argv: ["ld-linux-x86-64.so.2", "--list", "--inhibit-cache"],
      expected: undefined,
    },
    { name: "empty argv", argv: [], expected: undefined },
  ];

  it.each(cases)("$name", ({ argv, expected }) => {
    expect(foregroundNameFromArgv(argv)).toBe(expected);
  });
});

// The darwin edge node-pty hands us: its `process` getter returns `undefined`
// whenever `pty_getproc` cannot name the foreground pgrp — `tcgetpgrp(3)` is -1
// in the window before the child claims the tty, and `p_comm` is empty during
// an `exec` (linux's `|| this._file` always yields a string instead). `list()`
// and the `foreground` tap read a name on every burst, so a predicate that
// dereferenced `undefined` took the whole terminal list down on darwin.
describe("isDynamicLoader", () => {
  it("reads an absent name as not-a-loader, never throws", () => {
    expect(isDynamicLoader(undefined)).toBe(false);
    expect(isDynamicLoader("ld-linux-x86-64.so.2")).toBe(true);
  });
});

// Linux-only: on Darwin node-pty reports `p_comm`, so `readProcCmdline` returns
// `undefined` and there is nothing to read. `skipIf` (not an early `return`)
// keeps that visible as a SKIP on the macOS lanes rather than a green no-op.
// Daemon-gated: the real-child read forks a live `process.execPath`, so a bare
// `vitest` must skip the block (the #1375 fork bomb).
describeDaemon("readProcCmdline", () => {
  it.skipIf(process.platform !== "linux")(
    "reads a live child's argv from /proc",
    async () => {
      // `node:fs` only — the same reader the loader path uses, proven against a
      // real child with known args (the loader case itself needs a real
      // loader-wrapped binary, which this repo does not ship).
      const code = "setTimeout(() => {}, 10000)";
      const child = spawn(process.execPath, ["-e", code, "kolu-argv-arg"]);
      try {
        await waitFor(() => readProcCmdline(child.pid!) !== undefined);
        const argv = readProcCmdline(child.pid!);
        expect(argv?.[0]).toBe(process.execPath);
        expect(argv?.slice(1)).toEqual(["-e", code, "kolu-argv-arg"]);
      } finally {
        child.kill();
      }
    },
  );

  it.skipIf(process.platform !== "linux")(
    "returns undefined for a pid that cannot be read",
    () => {
      // A pid above the kernel's maximum can never exist → the read fails.
      expect(readProcCmdline(2 ** 30)).toBeUndefined();
    },
  );
});

// ── PTY host (real node-pty children) ──────────────────────────────────

/** A minimal env that lets `/bin/sh` find `sleep` etc. */
const shellEnv = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  TERM: "xterm-256color",
};

async function waitFor(
  fn: () => boolean | Promise<boolean>,
  ms = 3000,
): Promise<void> {
  const start = Date.now();
  while (!(await fn())) {
    if (Date.now() - start > ms) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The command `subscribeCommandRun` replays on attach — the ONE public reader
 *  of the retained mark (the sensor's snapshot-first source). There is no
 *  synchronous getter: a second read path would be a second contract. */
async function retainedCommand(
  host: PtyHost,
  id: PtyId,
): Promise<string | undefined> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.map(host.subscribeCommandRun(id), (sub) => sub.retained),
    ),
  );
}

/** First frame of a tap, with the subscription ESTABLISHED before this returns
 *  (`subscribeFrames` issues the first pull, which is the subscribe). */
async function firstEvent<T>(
  stream: Stream.Stream<T, unknown>,
  ms = 3000,
): Promise<T> {
  const frames = subscribeFrames(stream);
  try {
    return await frames.next(ms);
  } finally {
    frames.close();
  }
}

describeDaemon("createPtyHost", () => {
  let host: PtyHost;

  afterEach(() => {
    host?.dispose();
  });

  it("spawns a shell and mirrors its output", async () => {
    host = createPtyHost({ log: silentLog });
    const { id, pid } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "printf 'hello mirror\\n'; sleep 0.5"],
      env: shellEnv,
      cwd: "/tmp",
    });
    expect(pid).toBeGreaterThan(0);
    await waitFor(() => host.getScreenText(id).includes("hello mirror"));
    expect(host.getScreenText(id)).toContain("hello mirror");
  });

  it("viewport reads only the visible screen (the host's own rows)", async () => {
    host = createPtyHost({ log: silentLog });
    // A 10-row grid printing 30 lines: scrollback holds L01..L30, but the
    // visible screen is just the bottom screenful. `viewport` resolves to the
    // host's live `rows` — the CLI can't know it — so it drops the scrolled-off
    // top while a full read keeps it.
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: [
        "-c",
        "for i in $(seq 1 30); do printf 'L%02d\\n' $i; done; sleep 1",
      ],
      env: shellEnv,
      cwd: "/tmp",
      rows: 10,
      cols: 80,
    });
    await waitFor(() => host.getScreenText(id).includes("L30"));

    const full = host.getScreenText(id);
    expect(full).toContain("L01");
    expect(full).toContain("L30");

    // viewport (last `rows` = 10 lines) keeps the bottom of the buffer, never L01.
    const viewport = host.getScreenText(id, { kind: "viewport" });
    expect(viewport).toContain("L30");
    expect(viewport).not.toContain("L01");
  });

  it("delivers live output to attach() deltas", async () => {
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "printf 'live delta\\n'; sleep 0.5"],
      env: shellEnv,
      cwd: "/tmp",
    });
    // The attachment's scope spans the whole read: closing it is what
    // unsubscribes, so the deltas stay live for as long as this body runs.
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { deltas } = yield* host.attach(id);
          const frames = subscribeFrames(deltas);
          let seen = "";
          // Drain chunks until the marker appears (or the stream stalls). The
          // feed carries two kinds of item in one order; only the BYTES are
          // output, and nothing here resizes, so nothing else can arrive.
          while (!seen.includes("live delta")) {
            const item = yield* Effect.promise(() => frames.next(2000));
            if (item.kind === "bytes") seen += item.data;
          }
          frames.close();
          expect(seen).toContain("live delta");
        }),
      ),
    );
  });

  it("carries already-parsed output in the attach snapshot", async () => {
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "printf 'snap content\\n'; sleep 0.5"],
      env: shellEnv,
      cwd: "/tmp",
    });
    await waitFor(() => host.getScreenState(id).includes("snap content"));
    const { snapshot } = runScopedSync(host.attach(id));
    expect(snapshot).toContain("snap content");
  });

  it("keeps a wrapped URL on the cursor line intact across a narrowing resize", async () => {
    // A long URL printed WITHOUT a trailing newline leaves the cursor on the
    // wrapped line. xterm's reflow defaults to leaving the cursor's line alone
    // on a narrowing resize (then trims every row to the new width), which
    // truncates the overflow — a clicked web-link then opens a clipped address.
    // The headless terminal sets reflowCursorLine:true so the line rewraps and
    // the URL survives in the screen state a client restores on attach.
    const url =
      "https://example.com/path/to/a/really/long/resource?query=value&another=thing&more=stuff&x=12";
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      // The child must outlive the synchronous resize+read below: its exit
      // tears the entry down (disposes the headless terminal), after which
      // getScreenText returns "" and the assertion would fail for the wrong
      // reason. Sleep long enough to dwarf any scheduler stall — afterEach's
      // host.dispose() kills it the moment the test returns, so it never lingers.
      args: ["-c", `printf '%s' '${url}'; sleep 30`],
      env: shellEnv,
      cwd: "/tmp",
      cols: 80,
      rows: 24,
    });
    // Wait until the WHOLE (wrapped) URL has been parsed into the headless
    // screen. PTY output arrives in arbitrary chunks, so we join the wrapped
    // rows and wait for the full 92-char URL — not just an interior substring
    // that lands before the tail does — or the resize could fire on a
    // half-written URL and the final assertion would fail for the wrong reason.
    const joinedScreen = () => host.getScreenText(id).replace(/\n/g, "");
    await waitFor(() => joinedScreen().includes(url));
    // Narrow the grid: the URL was wrapped at 80 columns and must rewrap at 40.
    host.resize(id, 40, 24);
    // Joining the wrapped rows back together must still reproduce the whole URL;
    // a reflow that dropped the cursor line would leave a gap in the middle.
    expect(joinedScreen()).toContain(url);
  });

  it("exit() succeeds with the child's exit code", async () => {
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "exit 7"],
      env: shellEnv,
      cwd: "/tmp",
    });
    expect(await Effect.runPromise(host.exit(id))).toBe(7);
  });

  it("still resolves the real exit code after the PTY is torn down", async () => {
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "exit 5"],
      env: shellEnv,
      cwd: "/tmp",
    });
    expect(await Effect.runPromise(host.exit(id))).toBe(5);
    // Entry is gone from list() now, but a late query gets the real code
    // (the tombstone), not a fabricated 0.
    expect(host.list()).toHaveLength(0);
    expect(await Effect.runPromise(host.exit(id))).toBe(5);
  });

  it("exit for an id the tombstone no longer holds FAILS instead of fabricating 0 (K7)", async () => {
    // Past the tombstone cap (or never spawned at all) the host does not KNOW
    // the exit code. Answering `0` would be the caught-error→default shape this
    // repo bans in its most damaging spelling: a fabricated SUCCESS code that a
    // consumer reports to the user as "the command succeeded".
    host = createPtyHost({ log: silentLog });
    await expect(
      Effect.runPromise(host.exit("00000000-0000-0000-0000-000000000000")),
    ).rejects.toMatchObject({ _tag: "PtyNotFound" });
  });

  it("a PTY gone between the two liveness checks throws the TAGGED PtyNotFound (K6)", async () => {
    // The attach path checks liveness TWICE: the surface's `requirePtySync`
    // (typed `PtyNotFound`) and then, one Effect step later, `attach`'s own
    // `requireEntry`. A PTY that exits in the gap is a HEALTHY exit, and the
    // consumer (`padi`'s re-open loop) recognises it structurally by `_tag` — so
    // an untagged `Error` there turns a clean end into a spurious loud failure.
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "exit 0"],
      env: shellEnv,
      cwd: "/tmp",
    });
    // Check one passes — the PTY is live.
    expect(host.has(id)).toBe(true);
    // …and the exit lands in the gap.
    await Effect.runPromise(host.exit(id));
    await waitFor(() => !host.has(id));
    // Check two must speak the SAME vocabulary. `handle` is `requireEntry`'s
    // synchronous caller; `attach` is the one the gap is reachable through.
    let thrown: unknown;
    try {
      host.handle(id);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toMatchObject({ _tag: "PtyNotFound", id });
    await expect(
      Effect.runPromise(Effect.scoped(host.attach(id))),
    ).rejects.toMatchObject({ _tag: "PtyNotFound" });
  });

  it("publishes cwd on OSC 7", async () => {
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: [
        "-c",
        "printf '\\033]7;file://localhost/tmp/host-osc7\\033\\\\'; sleep 0.5",
      ],
      env: shellEnv,
      cwd: "/tmp",
    });
    const cwd = await firstEvent(host.subscribeCwd(id));
    expect(cwd).toBe("/tmp/host-osc7");
    expect(host.getCwd(id)).toBe("/tmp/host-osc7");
  });

  it("publishes the exact command line on OSC 633;E", async () => {
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "printf '\\033]633;E;git status\\033\\\\'; sleep 0.5"],
      env: shellEnv,
      cwd: "/tmp",
    });
    // The tap hands back the retention AND the live marks in one step; here
    // nothing is retained yet, so the mark arrives live.
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sub = yield* host.subscribeCommandRun(id);
          expect(sub.retained).toBeUndefined();
          expect(yield* Effect.promise(() => firstEvent(sub.marks))).toBe(
            "git status",
          );
        }),
      ),
    );
  });

  it("retains the last command line so a late reader catches up", async () => {
    // The retention `commandRun`'s snapshot-first source replays on subscribe:
    // a sensor attaching AFTER the OSC 633;E mark (e.g. a late/restarted padi)
    // must still learn the command, so the agent isn't shown as a non-agent
    // `node`. A long-lived shell keeps the entry alive past the mark.
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "printf '\\033]633;E;codex\\033\\\\'; sleep 5"],
      env: shellEnv,
      cwd: "/tmp",
    });
    await waitFor(async () => (await retainedCommand(host, id)) === "codex");
    expect(await retainedCommand(host, id)).toBe("codex");
    host.kill(id);
    await Effect.runPromise(host.exit(id));
  });

  // ── R2: command-rooted PTYs (#1872 lock 1 — the argv is not discarded) ──

  it("seeds the retained command from the argv for a command-rooted PTY", async () => {
    // A `kaval-tui create -- claude …` PTY has the agent as argv[0] and no
    // shell, so it never emits the OSC 633;E mark that is otherwise the
    // retained command's only writer. The daemon received the command line at
    // spawn — it must not discard it.
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "sleep 5"],
      commandRooted: true,
      env: shellEnv,
      cwd: "/tmp",
    });
    await waitFor(
      async () => (await retainedCommand(host, id)) === "/bin/sh -c 'sleep 5'",
    );
    expect(await retainedCommand(host, id)).toBe("/bin/sh -c 'sleep 5'");
    host.kill(id);
    await Effect.runPromise(host.exit(id));
  });

  it("does not seed a title (the title tap is live-only, no snapshot replay)", async () => {
    // The seed is the retained command ONLY: the commandRun source replays
    // snapshot-first (so a late padi sensor learns the command), but the title
    // tap is live-only — a seeded title would be erased by the foreground
    // sensor's first sample, so we deliberately don't seed one. The tile carries
    // the foreground process name.
    host = createPtyHost({ log: silentLog });
    // Use `/bin/sh` as argv[0] (a guaranteed-present binary, not a real agent
    // executable that CI may lack / a dev machine would actually launch) — the
    // seed is driven by `commandRooted`, not by argv[0] being a real agent.
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "sleep 5"],
      commandRooted: true,
      env: shellEnv,
      cwd: "/tmp",
    });
    // The command is seeded; the title is not.
    await waitFor(
      async () => (await retainedCommand(host, id)) === "/bin/sh -c 'sleep 5'",
    );
    expect(host.getTitle(id)).toBe("");
    host.kill(id);
    await Effect.runPromise(host.exit(id));
  });

  it("a live 633;E mark overrides the command-rooted seed (precedence)", async () => {
    // Seed writes first; a real shell command mark is the live last-writer.
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "printf '\\033]633;E;git status\\033\\\\'; sleep 0.5"],
      commandRooted: true,
      env: shellEnv,
      cwd: "/tmp",
    });
    await waitFor(
      async () => (await retainedCommand(host, id)) === "git status",
    );
    expect(await retainedCommand(host, id)).toBe("git status");
  });

  it("does NOT seed a command for a shell-rooted PTY (regression guard)", async () => {
    // The default (shell) path is unchanged: the retained command stays
    // undefined until a real 633;E mark — seeding every spawn would mislabel
    // every shell terminal.
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "sleep 0.5"],
      env: shellEnv,
      cwd: "/tmp",
    });
    // A beat for any (erroneous) seed to land; the shell emits no 633;E here.
    await new Promise((r) => setTimeout(r, 200));
    expect(await retainedCommand(host, id)).toBeUndefined();
  });

  it("publishes title changes on OSC 0/2", async () => {
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "printf '\\033]2;my title\\033\\\\'; sleep 0.5"],
      env: shellEnv,
      cwd: "/tmp",
    });
    expect(await firstEvent(host.subscribeTitle(id))).toBe("my title");
  });

  it("samples foregroundPid from OUTPUT alone — no OSC hook needed", async () => {
    // A bare `kaval-tui create` terminal carries none of kolu's rc-hooks, so it
    // emits no OSC 0/2 title or 633;E command mark — the only two triggers for
    // the OSC samplers. Agent detection keys on `foregroundPid`, so the
    // foreground tap must still publish it; the output-driven fallback does. Here
    // the process only ever PRINTS (no OSC anywhere), yet its foregroundPid lands
    // on the tap — without the fallback this subscribe would never resolve.
    host = createPtyHost({ log: silentLog });
    const { id, pid } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "echo working; sleep 5"],
      env: shellEnv,
      cwd: "/tmp",
    });
    // The non-interactive `sh -c` runs its commands in its own process group, so
    // the pty's foreground-group leader is the spawned shell itself. The tap's
    // `current` reading is taken at subscribe time — before the child has
    // claimed the tty it can still be undefined — so wait for the live sample
    // that carries it.
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sub = yield* host.subscribeForeground(id);
          const frames = subscribeFrames(sub.samples);
          const sample = yield* Effect.promise(() =>
            frames.until((s) => s.foregroundPid !== undefined, 3000),
          );
          frames.close();
          expect(sample.foregroundPid).toBe(pid);
        }),
      ),
    );
    host.kill(id);
    await Effect.runPromise(host.exit(id));
  });

  it("trims the headless mirror to its configured scrollback under heavy output", async () => {
    // The per-terminal mirror is what accumulates in kaval's heap, so it must
    // honour the (small) spawn scrollback: FIRSTLINE drops, LASTLINE stays, and
    // the buffer is bounded — not the full 400+ lines. See kaval-heap-oom.mdx.
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: [
        "-c",
        "printf 'FIRSTLINE\\n'; for i in $(seq 1 400); do printf 'fill%s\\n' \"$i\"; done; printf 'LASTLINE\\n'; sleep 30",
      ],
      env: shellEnv,
      cwd: "/tmp",
      rows: 24,
      scrollback: 50,
    });
    await waitFor(() => host.getScreenText(id).includes("LASTLINE"));
    const text = host.getScreenText(id);
    expect(text).toContain("LASTLINE");
    expect(text).not.toContain("FIRSTLINE");
    expect(text.split("\n").length).toBeLessThan(120);
  });

  it("still serves the live jobs at a small mirror (metadata, screen-text tail, cold-attach repaint)", async () => {
    // Shrinking the mirror must NOT starve the jobs that read it: the OSC
    // metadata taps are parse-time callbacks (depth-independent), and the
    // screen-text tail + cold-attach snapshot only need the visible screen — all
    // still work when output far exceeds the tiny scrollback.
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: [
        "-c",
        "printf '\\033]7;file://localhost/tmp/deep\\033\\\\'; for i in $(seq 1 400); do printf 'fill%s\\n' \"$i\"; done; printf 'TAILMARK\\n'; sleep 30",
      ],
      env: shellEnv,
      cwd: "/tmp",
      rows: 24,
      scrollback: 50,
    });
    // (a) metadata: OSC 7 cwd is parsed regardless of mirror depth.
    await waitFor(() => host.getCwd(id) === "/tmp/deep");
    expect(host.getCwd(id)).toBe("/tmp/deep");
    // (b) a screen-text tail read still sees the recent screen.
    await waitFor(() => host.getScreenText(id).includes("TAILMARK"));
    expect(host.getScreenText(id, { kind: "tail", lines: 24 })).toContain(
      "TAILMARK",
    );
    // (c) a cold-attaching client repaints the recent output from the snapshot.
    expect(runScopedSync(host.attach(id)).snapshot).toContain("TAILMARK");
  });

  it("answers XTVERSION (CSI > q) so a querying child is unblocked", async () => {
    host = createPtyHost({ log: silentLog });
    // Emit the XTVERSION query (CSI > 0 q) and idle. The headless handler writes
    // the DCS reply (`ESC P > | xterm-headless(kolu) ESC \\`) to the child's
    // PTY; the cooked TTY echoes that input straight back into the mirror, so
    // the model string appearing on screen proves the child received the reply.
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "printf '\\033[>0q'; sleep 1"],
      env: shellEnv,
      cwd: "/tmp",
    });
    await waitFor(() => host.getScreenText(id).includes(HEADLESS_TERM_ID));
    expect(host.getScreenText(id)).toContain(HEADLESS_TERM_ID);
  });

  it("consumes XTVERSION with Ps > 0 without writing a reply", async () => {
    host = createPtyHost({ log: silentLog });
    // CSI > 1 q is not a version request; the handler consumes it but must NOT
    // synthesize a DCS reply. A SENTINEL printed after the query gives the
    // mirror something to settle on, after which the model string must be
    // absent — proving no reply was written (and thus nothing echoed back).
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "printf '\\033[>1qSENTINEL_DONE'; sleep 1"],
      env: shellEnv,
      cwd: "/tmp",
    });
    await waitFor(() => host.getScreenText(id).includes("SENTINEL_DONE"));
    expect(host.getScreenText(id)).not.toContain(HEADLESS_TERM_ID);
  });

  // The host-answered arm of the device-query table, executed: a real program
  // in raw mode sends the query and compares, byte for byte, what it reads
  // back with the table's `reply` — so the program hears exactly those bytes,
  // once, and nothing else.
  for (const { name, query, reply } of HOST_ANSWERED_DEVICE_QUERIES) {
    it(`answers ${name} with exactly the table's reply`, async () => {
      host = createPtyHost({ log: silentLog });
      const script = [
        "const [want, query] = process.argv.slice(1).map((a) => Buffer.from(a, 'base64').toString('latin1'));",
        "process.stdin.setRawMode(true);",
        "let got = '';",
        "const done = (s) => { clearTimeout(t); process.stdin.pause(); process.stdout.write('\\r\\n' + s + '\\r\\n'); setTimeout(() => process.exit(0), 2000); };",
        "const t = setTimeout(() => done(got === want ? 'REPLY-OK' : 'REPLY-BAD'), 1500);",
        "process.stdin.on('data', (b) => { got += b.toString('latin1'); if (got.length > want.length) done('REPLY-BAD'); });",
        "process.stdout.write(query);",
      ].join("\n");
      const b64 = (s: string) => Buffer.from(s, "latin1").toString("base64");
      const { id } = host.spawn({
        shell: process.execPath,
        args: ["-e", script, b64(reply), b64(query)],
        env: shellEnv,
        cwd: "/tmp",
      });
      await waitFor(() => /REPLY-(OK|BAD)/.test(host.getScreenText(id)));
      expect(host.getScreenText(id)).toContain("REPLY-OK");
    });
  }

  /** A stand-in program for the status tests: `/bin/sh` running `steps`, with
   *  a `read` between them so each step waits for one line on its input — the
   *  test advances it by writing `\n`, never by a clock. */
  const steppedProgram = (steps: string[]): string =>
    ["read _", ...steps.flatMap((s) => [s, "read _"])].join("; ");
  const b64 = (text: string): string =>
    Buffer.from(text, "utf8").toString("base64");

  it("keeps a program's status records: reports, a new prompt, and cleaned words", async () => {
    host = createPtyHost({ log: silentLog });
    // The root goes `working` with a line and a percentage, a child reports
    // `done` — twice, the second changing nothing — then a new shell prompt
    // (OSC 133 A) ends the `working` record and keeps the `done` one. Each
    // `msg` carries a character the cleaner removes.
    const pushing = b64("Pushing\u200B image");
    const finished = b64("All\u202E done");
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: [
        "-c",
        steppedProgram([
          `printf '\\033]7501;state=working:app=prog:progress=40:msg=${pushing}\\033\\\\'`,
          `printf '\\033]7501;state=done:id=sub:msg=${finished}\\007'; printf '\\033]7501;state=done:id=sub:msg=${finished}\\007'`,
          "printf '\\033]133;A\\007'",
        ]),
      ],
      env: shellEnv,
      cwd: "/tmp",
    });
    const working = {
      id: null,
      state: "working",
      kind: null,
      app: "prog",
      msg: "Pushing image",
      progress: 40,
    };
    const sub = {
      id: "sub",
      state: "done",
      kind: null,
      msg: "All done",
      progress: null,
    };
    const both = [working, { ...sub, app: "prog" }];
    const last = [{ ...sub, app: null }];
    const seen: (readonly ProgramStatusRecord[])[] = [];
    let lateWhileRootStood: readonly ProgramStatusRecord[] | undefined;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* host.subscribeProgramStatus(id);
          seen.push(subscription.current);
          const frames = subscribeFrames(subscription.frames);
          host.write(id, "\n");
          yield* Effect.promise(() =>
            frames.until((f) => {
              seen.push(f);
              // A late subscriber, while the child takes the root's `app`:
              // it must start from the view the frames carry, not the raw
              // records (where the child's `app` is still null).
              if (f.length === 2)
                lateWhileRootStood = runScopedSync(
                  host.subscribeProgramStatus(id),
                ).current;
              if (f.length === 1 && f[0]?.state === "done") return true;
              host.write(id, "\n");
              return false;
            }),
          );
          frames.close();
        }),
      ),
    );
    // One frame per change, from the empty set: the repeated `done` report
    // changed nothing and sent nothing. While the root stood, the child took
    // its `app`; with the root gone, it has no ancestor left to take one from.
    expect(seen).toEqual([[], [working], both, last]);
    expect(lateWhileRootStood).toEqual(both);
    // The words reach the frames cleaned; what the program wrote does not.
    for (const frame of seen) {
      expect(JSON.stringify(frame)).not.toContain(pushing);
      expect(JSON.stringify(frame)).not.toContain(finished);
    }
    // A late subscriber starts from the set as it stands.
    expect(runScopedSync(host.subscribeProgramStatus(id)).current).toEqual(
      last,
    );
  });

  it("a prompt mark ends a failed report and keeps a done one", async () => {
    host = createPtyHost({ log: silentLog });
    // The program fails, the shell's prompt mark follows: nothing is left.
    // Then it reports done and the same mark follows: done stays. The last
    // step's working child shows the second mark was read (parse order) and
    // changed nothing.
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: [
        "-c",
        steppedProgram([
          "printf '\\033]7501;state=error:app=prog\\007'",
          "printf '\\033]133;A\\007'",
          "printf '\\033]7501;state=done:app=prog\\007'",
          "printf '\\033]133;A\\007'; printf '\\033]7501;state=working:id=next\\007'",
        ]),
      ],
      env: shellEnv,
      cwd: "/tmp",
    });
    const root = (state: "error" | "done") => ({
      id: null,
      state,
      kind: null,
      app: "prog",
      msg: null,
      progress: null,
    });
    const next = {
      id: "next",
      state: "working",
      kind: null,
      app: "prog",
      msg: null,
      progress: null,
    };
    const seen: (readonly ProgramStatusRecord[])[] = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* host.subscribeProgramStatus(id);
          seen.push(subscription.current);
          const frames = subscribeFrames(subscription.frames);
          host.write(id, "\n");
          yield* Effect.promise(() =>
            frames.until((f) => {
              seen.push(f);
              if (f.length === 2) return true;
              host.write(id, "\n");
              return false;
            }),
          );
          frames.close();
        }),
      ),
    );
    expect(seen).toEqual([
      [],
      [root("error")],
      [],
      [root("done")],
      [root("done"), next],
    ]);
  });

  it("a reader that pulls nothing through a burst of reports ends on the last set, still subscribed", async () => {
    host = createPtyHost({ log: silentLog });
    // More changes than a queued feed holds (10,000) land before the reader
    // pulls once. Each report changes the set (the percentage moves), so each
    // is published.
    const burst = 10_050;
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: [
        "-c",
        steppedProgram([
          `i=0; while [ $i -lt ${burst} ]; do printf '\\033]7501;state=working:progress=%d\\007' $((i % 101)); i=$((i+1)); done; printf '\\033]7501;state=blocked:app=burst\\007'`,
          "printf '\\033]7501;state=done:app=burst\\007'",
        ]),
      ],
      env: shellEnv,
      cwd: "/tmp",
    });
    const record = (state: "blocked" | "done") => [
      { id: null, state, kind: null, app: "burst", msg: null, progress: null },
    ];
    const [first, second] = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          // The idle reader: subscribed before the burst, pulled only after.
          const idle = yield* host.subscribeProgramStatus(id);
          // A reader that keeps up tells us when the burst has landed.
          const watcher = subscribeFrames(
            (yield* host.subscribeProgramStatus(id)).frames,
          );
          host.write(id, "\n");
          yield* Effect.promise(() =>
            watcher.until((f) => f[0]?.state === "blocked"),
          );
          watcher.close();
          const frames = subscribeFrames(idle.frames);
          const first = yield* Effect.promise(() => frames.next());
          // Still subscribed: the program's next report reaches it.
          host.write(id, "\n");
          const second = yield* Effect.promise(() => frames.next());
          frames.close();
          return [first, second] as const;
        }),
      ),
    );
    // Its first pull is the last set, not the first of 10,051 changes, and the
    // next is the next change: nothing in between was queued for it.
    expect(first).toEqual(record("blocked"));
    expect(second).toEqual(record("done"));
  });

  /** Run `script` in a fresh PTY and return exactly the program notifications
   *  it sends: the first `count`, then proof that nothing more arrives within
   *  `quietMs`. Subscribed before the spawn, since the feed is live only. */
  async function programNotificationsOf(
    script: string[],
    count: number,
    quietMs = 1500,
  ): Promise<unknown[]> {
    host = createPtyHost({ log: silentLog });
    const frames = subscribeFrames(host.subscribeProgramNotifications());
    try {
      const { id } = host.spawn({
        shell: "/bin/sh",
        args: ["-c", [...script, "sleep 5"].join("; ")],
        env: shellEnv,
        cwd: "/tmp",
      });
      const seen: unknown[] = [];
      for (let i = 0; i < count; i++) {
        const frame = await frames.next(5000);
        expect(frame.id).toBe(id);
        seen.push(frame.notification);
      }
      await expect(frames.next(quietMs)).rejects.toThrow("timed out");
      return seen;
    } finally {
      frames.close();
    }
  }

  it("rings for a lone BEL, never for the BEL that ends an OSC, and a progress report is silent", async () => {
    // A title and a ConEmu progress report, each ended by BEL, then a message
    // (ended by ST) — the first frame. Past the bell's quiet second after it,
    // a lone BEL rings. Had either OSC-ending BEL rung, it would come first.
    const seen = await programNotificationsOf(
      [
        "printf '\\033]0;a title\\007'",
        "printf '\\033]9;4;1;50\\007'",
        "printf '\\033]9;4\\007'",
        "printf '\\033]9;after\\033\\\\'",
        "sleep 1.3",
        "printf '\\007'",
      ],
      2,
    );
    expect(seen).toEqual([
      { type: "message", title: "after", body: null },
      { type: "bell" },
    ]);
  });

  it("decodes OSC 9, OSC 777 and chunked OSC 99, cleaned", async () => {
    const seen = await programNotificationsOf(
      [
        "printf '\\033]9;build \\342\\200\\256done\\033\\\\'",
        "printf '\\033]777;notify;Tests;3 passed; 0 failed\\007'",
        "printf '\\033]99;i=job:d=0;Deploy\\033\\\\'",
        "printf '\\033]99;i=job:p=body:e=1;ZmluaXNoZWQ=\\033\\\\'",
      ],
      3,
    );
    expect(seen).toEqual([
      { type: "message", title: "build done", body: null },
      { type: "message", title: "Tests", body: "3 passed; 0 failed" },
      { type: "message", title: "Deploy", body: "finished" },
    ]);
  });

  it("caps a flood at the burst, and writes nothing back to the program", async () => {
    // Twelve messages after an OSC 99 query: three get through. A reply to
    // the query, written to the PTY's input, would be echoed by the tty onto
    // the screen.
    const seen = await programNotificationsOf(
      [
        "printf '\\033]99;i=q:p=?;\\033\\\\'",
        "for i in 1 2 3 4 5 6 7 8 9 10 11 12; do printf '\\033]9;flood %s\\033\\\\' $i; done",
      ],
      3,
    );
    expect(seen).toEqual(
      [1, 2, 3].map((n) => ({
        type: "message",
        title: `flood ${n}`,
        body: null,
      })),
    );
    const [pty] = host.list();
    expect(pty && host.getScreenText(pty.id)).not.toContain("99");
  });

  it("routes write() to the child and lists live PTYs", async () => {
    host = createPtyHost({ log: silentLog });
    // A non-interactive shell reads one line and prints an unmistakable reply.
    // Unlike the old interactive shell, `sh -c` loads no host rc files.
    const { id, pid } = host.spawn({
      shell: "/bin/sh",
      args: [
        "-c",
        "IFS= read -r line; printf 'received:%s\\n' \"$line\"; sleep 5",
      ],
      commandRooted: true,
      env: shellEnv,
      cwd: "/tmp",
    });
    expect(host.list()).toEqual([
      expect.objectContaining({ id, pid, cwd: "/tmp" }),
    ]);
    host.write(id, "kolu_write_ok\n");
    await waitFor(() =>
      host.getScreenText(id).includes("received:kolu_write_ok"),
    );
    expect(host.getScreenText(id)).toContain("received:kolu_write_ok");
    expect(host.getProcess(id)).toBeTypeOf("string");
    host.kill(id);
    await Effect.runPromise(host.exit(id));
  });

  it("removes the PTY from list() after kill", async () => {
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "sleep 5"],
      env: shellEnv,
      cwd: "/tmp",
    });
    expect(host.list()).toHaveLength(1);
    host.kill(id);
    await Effect.runPromise(host.exit(id));
    expect(host.list()).toHaveLength(0);
  });

  it("vends a per-PTY handle that delegates to the host", async () => {
    host = createPtyHost({ log: silentLog });
    const { id, pid } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "sleep 5"],
      env: shellEnv,
      cwd: "/tmp",
    });
    const handle = host.handle(id);
    expect(handle.pid).toBe(pid);
    expect(handle.cwd).toBe("/tmp");
    expect(typeof handle.process).toBe("string");
    host.kill(id);
    await Effect.runPromise(host.exit(id));
  });

  it("announces a spawn on the inventory feed as `created`", async () => {
    host = createPtyHost({ log: silentLog });
    // Subscribe BEFORE spawning — the eager-subscribe contract means a spawn on
    // the very next line is captured, not raced away. This is the property a
    // consumer (kolu-server) leans on to never miss an out-of-band create.
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const inv = yield* host.subscribeInventory();
          expect(inv.entries).toEqual([]);
          const frames = subscribeFrames(inv.deltas);
          const { id, pid } = host.spawn({
            shell: "/bin/sh",
            args: ["-c", "sleep 5"],
            env: shellEnv,
            cwd: "/tmp",
          });
          expect(yield* Effect.promise(() => frames.next(3000))).toEqual({
            kind: "created",
            entry: expect.objectContaining({ id, pid, cwd: "/tmp" }),
          });
          frames.close();
          host.kill(id);
          yield* host.exit(id);
        }),
      ),
    );
  });

  it("announces a teardown on the inventory feed as `exited`", async () => {
    host = createPtyHost({ log: silentLog });
    // Subscribe BEFORE spawning so neither delta can race the subscription:
    // a `/bin/sh -c 'exit 0'` would otherwise be free to exit (and publish its
    // `exited` to nobody — dropped, no replay) before a post-spawn subscribe
    // registers. Spawn a long-lived shell, consume its `created`, then KILL it
    // to make the `exited` deterministic.
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const inv = yield* host.subscribeInventory();
          const frames = subscribeFrames(inv.deltas);
          const { id } = host.spawn({
            shell: "/bin/sh",
            args: ["-c", "sleep 5"],
            env: shellEnv,
            cwd: "/tmp",
          });
          expect(yield* Effect.promise(() => frames.next(3000))).toMatchObject({
            kind: "created",
          });
          host.kill(id);
          yield* host.exit(id);
          expect(yield* Effect.promise(() => frames.next(3000))).toEqual({
            kind: "exited",
            id,
          });
          frames.close();
        }),
      ),
    );
  });

  it("fans the inventory feed out to multiple independent subscribers", async () => {
    host = createPtyHost({ log: silentLog });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const a = subscribeFrames((yield* host.subscribeInventory()).deltas);
          const b = subscribeFrames((yield* host.subscribeInventory()).deltas);
          const { id } = host.spawn({
            shell: "/bin/sh",
            args: ["-c", "sleep 5"],
            env: shellEnv,
            cwd: "/tmp",
          });
          expect(yield* Effect.promise(() => a.next(3000))).toMatchObject({
            kind: "created",
          });
          expect(yield* Effect.promise(() => b.next(3000))).toMatchObject({
            kind: "created",
          });
          a.close();
          b.close();
          host.kill(id);
          yield* host.exit(id);
        }),
      ),
    );
  });
});

/**
 * The device-query contract — the executable form of the invariant that was
 * previously prose-only on both sides ("client-suppressed ⇒ server-answered",
 * `@kolu/terminal-protocol` (responseFilter) ⇄ the answerer/forwarder here).
 *
 * Every query class the client filter suppresses is in exactly one of two
 * deliberate states, and these tests pin the full table so drift on either
 * side (an xterm upgrade changing what the headless answers; a new suppressed
 * class added to the filter) breaks loudly instead of hanging a TUI silently:
 *
 *   1. ANSWERED — the headless answers it (natively, or via the hand-rolled
 *      XTVERSION handler) and the reply is forwarded to the child. Suppressing
 *      the mirroring client's duplicate is then safe: exactly one answerer.
 *   2. UNIFORMLY SILENT — NOBODY answers through kolu (the headless doesn't
 *      synthesize it, the forwarder drops `ESC ]` regardless, and the client
 *      filter suppresses the browser's theme-derived answer). Programs
 *      querying these (colour reports, window geometry) carry their own
 *      timeout fallbacks; consistent silence beats per-client divergence.
 */
describeDaemon("device-query contract — suppressed ⇄ answered pairing", () => {
  function freshHeadless(): InstanceType<typeof Terminal> {
    return new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
  }

  async function repliesTo(
    term: InstanceType<typeof Terminal>,
    query: string,
  ): Promise<string[]> {
    const got: string[] = [];
    const sub = term.onData((d: string) => got.push(d));
    await writeAndFlush(term, query);
    sub.dispose();
    return got;
  }

  it("every reply the headless natively emits is a shape the client filter suppresses", async () => {
    const term = freshHeadless();
    // The matrix is DATA in @kolu/terminal-protocol — this test executes it
    // against a real headless so the policy and implementation can't drift.
    for (const { name, query } of ANSWERED_DEVICE_QUERIES) {
      const replies = await repliesTo(term, query);
      expect(replies.length, `${name}: headless must answer`).toBeGreaterThan(
        0,
      );
      for (const reply of replies) {
        // The pairing itself: the server's own answer is exactly the shape
        // the client filter drops — so the duplicate-drop can never eat a
        // reply the headless wouldn't have produced itself.
        expect(
          isTerminalQueryResponse(reply),
          `${name}: reply ${JSON.stringify(reply)} must match the suppressed grammars`,
        ).toBe(true);
      }
    }
    term.dispose();
  });

  it("the hand-rolled XTVERSION reply is a shape the client filter suppresses", () => {
    // The one class the headless has no built-in answerer for — ptyHost's
    // CSI > q handler synthesizes the DCS reply (answered behaviorally in
    // "answers XTVERSION" above); this pins its shape to the filter grammar.
    expect(isTerminalQueryResponse(`\x1bP>|${HEADLESS_TERM_ID}\x1b\\`)).toBe(
      true,
    );
  });

  it("colour and window-report queries are uniformly silent — the headless answers none", async () => {
    // The filter suppresses the BROWSER's answers to these (it has a theme
    // and a window; the headless has neither), keeping kolu's two clients
    // consistent with the headless's silence: through kolu, nobody answers,
    // and the querying program's own timeout fallback kicks in. If an xterm
    // upgrade starts answering any of these, this pin fails → re-audit the
    // forwarder's `ESC ]` drop and the filter comments together.
    const term = freshHeadless();
    for (const { name, query } of SILENT_DEVICE_QUERIES) {
      const replies = await repliesTo(term, query);
      expect(replies, `${name}: expected uniform silence`).toEqual([]);
    }
    term.dispose();
  });

  it("a colour query through a real PTY yields silence, never reply garbage", async () => {
    // End-to-end form of the same contract, covering the forwarder's
    // `startsWith("\\x1b]")` drop guard: even if the headless ever emitted an
    // OSC reply, it must not reach the child (where the cooked tty would echo
    // it back as visible escape soup — the original yazi-bug class). The
    // child's raw output (attach deltas, echo included) must never contain a
    // colour REPLY (`rgb:`), only the query the child itself printed.
    const host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "printf '\\033]11;?\\007'; printf 'OSC_SENTINEL'; sleep 1"],
      env: shellEnv,
      cwd: "/tmp",
    });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { deltas } = yield* host.attach(id);
          const frames = subscribeFrames(deltas);
          let raw = "";
          while (!raw.includes("OSC_SENTINEL")) {
            const item = yield* Effect.promise(() => frames.next(2500));
            if (item.kind === "bytes") raw += item.data;
          }
          frames.close();
          expect(raw).toContain("OSC_SENTINEL");
          expect(raw).not.toContain("rgb:");
        }),
      ),
    );
    host.dispose();
  });
});

// PR1 of the kaval-memory plan (docs/atlas/.../kaval-memory-architecture.mdx):
// a reconnect storm — a WebSocket disconnect that interrupts every in-flight
// attach and re-issues it — must not serialize the mirror N times. These guard
// the two defenses without bounding the snapshot (that's PR2, and would change
// what a reload restores): an attach on an already-interrupted fiber does ZERO
// work, and a burst of attaches within one publish-epoch shares a single
// serialize.
describeDaemon("attach() reconnect-storm defenses", () => {
  let host: PtyHost;

  // These tests count serialize() calls, so they settle on output via
  // getScreenText (a plain buffer read) rather than getScreenState (which now
  // shares the snapshot memo) — otherwise the settle poll would pre-populate
  // the memo and skew the count. The aborted test below deliberately differs.
  afterEach(() => {
    vi.restoreAllMocks();
    host?.dispose();
  });

  it("does zero work for an attach on an already-interrupted fiber", async () => {
    // The re-issued half of a reconnect storm, whose client has gone: the attach
    // must serialize nothing. Under the AbortSignal face this was an explicit
    // already-aborted fast path returning an empty snapshot; under interruption
    // it is structural — an interrupted fiber never reaches the attach at all —
    // so the pin is that the effect is issued and NOTHING happens.
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "printf 'abort marker\\n'; sleep 1"],
      env: shellEnv,
      cwd: "/tmp",
    });
    // Settle real on-screen content, so a *live* attach would be non-empty.
    await waitFor(() => host.getScreenState(id).includes("abort marker"));

    const serializeSpy = vi.spyOn(SerializeAddon.prototype, "serialize");
    const exit = Effect.runSyncExit(
      Effect.scoped(
        Effect.flatMap(Effect.interrupt, () =>
          host.attach(id, { resizeTo: { cols: 37, rows: 11 } }),
        ),
      ),
    );

    expect(exit._tag).toBe("Failure");
    expect(serializeSpy).not.toHaveBeenCalled();
  });

  it("does not resize the shared PTY for an attach on an already-interrupted fiber", async () => {
    // `resizeTo` mutates state EVERY attached client can see — it SIGWINCHes the
    // child, reflows the shared mirror, and on a width change bumps the reflow
    // epoch that stales other clients' backfill cursors. A subscriber that is
    // already gone must not inflict that on everyone else. Without the guard a
    // re-issued reconnect-storm attach carrying a different grid silently
    // re-sizes a terminal nobody asked to resize.
    // A 60-column token: one unwrapped row at the spawned 100 columns, but two
    // rows once reflowed to 37 — so the mirror's own rendered text reports
    // whether a resize happened, with no test-only accessor to add.
    const wide = "W".repeat(60);
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", `printf '${wide}\\n'; sleep 1`],
      env: shellEnv,
      cwd: "/tmp",
      cols: 100,
      rows: 30,
    });
    await waitFor(() => host.getScreenText(id).includes(wide));

    Effect.runSyncExit(
      Effect.scoped(
        Effect.flatMap(Effect.interrupt, () =>
          host.attach(id, { resizeTo: { cols: 37, rows: 11 } }),
        ),
      ),
    );

    // Still one unwrapped row — the interrupted attach left the shared grid alone.
    expect(host.getScreenText(id)).toContain(wide);
  });

  it("coalesces a burst of attaches within one publish-epoch into one serialize", async () => {
    host = createPtyHost({ log: silentLog });
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "printf 'idle marker\\n'; sleep 1"],
      env: shellEnv,
      cwd: "/tmp",
    });
    await waitFor(() => host.getScreenText(id).includes("idle marker"));

    const serializeSpy = vi.spyOn(SerializeAddon.prototype, "serialize");
    // A synchronous burst — no task boundary between calls, so no publish can
    // interleave: all 25 attaches fall in one publish-epoch.
    const snaps = Array.from(
      { length: 25 },
      () => runScopedSync(host.attach(id)).snapshot,
    );

    expect(serializeSpy).toHaveBeenCalledTimes(1);
    for (const s of snaps) expect(s).toContain("idle marker");
  });

  it("re-serializes after new output ends the epoch (cache cleared on publish)", async () => {
    host = createPtyHost({ log: silentLog });
    // A long-lived shell reading commands from its stdin: each output chunk is
    // triggered by an explicit host.write(), NOT a timed printf. So the second
    // chunk lands strictly after the epoch-1 attaches — the "first arrived,
    // second not yet" boundary is test-controlled, never a race a slow CI
    // worker can lose by printing both before the first poll observes either.
    const { id } = host.spawn({
      shell: "/bin/sh",
      env: shellEnv,
      cwd: "/tmp",
    });
    host.write(id, "echo first\n");
    await waitFor(() => host.getScreenText(id).includes("first"));

    const serializeSpy = vi.spyOn(SerializeAddon.prototype, "serialize");
    runScopedSync(host.attach(id));
    runScopedSync(host.attach(id));
    expect(serializeSpy).toHaveBeenCalledTimes(1); // epoch 1: coalesced

    // A second output chunk publishes and must invalidate the cache — driven by
    // an explicit write, so it falls strictly after the epoch-1 attaches above.
    host.write(id, "echo second\n");
    await waitFor(() => host.getScreenText(id).includes("second"));
    const { snapshot } = runScopedSync(host.attach(id));
    expect(serializeSpy).toHaveBeenCalledTimes(2); // epoch 2 re-serialized, not reused
    expect(snapshot).toContain("second");
  });

  it("re-serializes after a resize reflows the mirror (cache cleared on resize)", async () => {
    host = createPtyHost({ log: silentLog });
    // A 91-col marker line wraps at the default 80 cols and unwraps at 120, so
    // the resize reflows the serialized layout — and does so with NO data
    // publish, the path that exposes the missed invalidation.
    const { id } = host.spawn({
      shell: "/bin/sh",
      args: ["-c", "printf 'WIDEMARK%083d\\n' 0; sleep 1"],
      env: shellEnv,
      cwd: "/tmp",
    });
    await waitFor(() => host.getScreenText(id).includes("WIDEMARK"));

    const serializeSpy = vi.spyOn(SerializeAddon.prototype, "serialize");
    // First attach in this epoch serializes and memoizes the 80-col snapshot.
    const first = runScopedSync(host.attach(id)).snapshot;
    expect(serializeSpy).toHaveBeenCalledTimes(1);

    // resize() reflows the mirror with no output to clear the memo — without
    // invalidation the next same-epoch attach hands back the stale 80-col snap.
    serializeSpy.mockClear();
    host.resize(id, 120, 24);
    // ASYNC, unlike every other attach in this file: the resize above opened a
    // resize window (kolu#2362), and an attach arriving into one ALREADY open
    // parks until it closes before taking its fused subscribe+serialize
    // reading. The fusion itself is unchanged — still one synchronous step —
    // but it now happens after a wait, which `runScopedSync` cannot express.
    const second = (await Effect.runPromise(Effect.scoped(host.attach(id))))
      .snapshot;

    expect(serializeSpy).toHaveBeenCalledTimes(1); // re-serialized, not reused
    expect(second).not.toBe(first); // reflects the new 120-col layout
  });
});
