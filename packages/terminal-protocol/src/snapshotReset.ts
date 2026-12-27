/**
 * Undo every terminal mode a replayed `@xterm/addon-serialize` snapshot (or
 * the live deltas after it) may have switched on in the receiving terminal —
 * alt-buffer, mouse tracking, bracketed paste, app cursor/keypad modes, a
 * hidden cursor, a scroll region, an open hyperlink. A client that painted a
 * snapshot onto a REAL terminal (kaval-tui attach) must emit this on every exit
 * path, or it leaves the user's shell wrecked; "restore" is much more than
 * un-raw-ing stdin.
 *
 * SOURCE OF TRUTH: this list is the reciprocal of the mode vocabulary the
 * `@xterm/addon-serialize` pinned in the root `package.json` overrides can
 * emit in a snapshot (`_serializeModes`, `_serializeScrollRegion`, and the pen's
 * hyperlink it leaves open last). An xterm/serialize upgrade that starts
 * serializing new modes (kitty keyboard, sixel scrolling, …) must extend this
 * reset — audit it on every bump.
 */
export const SNAPSHOT_TTY_RESET =
  "\x1b[?1049l" + // leave the alt screen (back to the user's shell buffer)
  // Full-screen scroll region. DECSTBM homes the cursor, so it sits inside a
  // cursor save/restore: the shell's prompt stays where it was.
  "\x1b7\x1b[r\x1b8" +
  // Close any open hyperlink (OSC 8). After the restore above, which brings
  // back the pen it saved, link included.
  "\x1b]8;;\x1b\\" +
  "\x1b[?9l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l" + // mouse reporting off
  "\x1b[?1004l" + // focus reporting off
  "\x1b[?2004l" + // bracketed paste off
  "\x1b[?1l\x1b>" + // normal cursor keys + numeric keypad
  "\x1b[?7h" + // autowrap back on
  "\x1b[0m" + // SGR reset
  "\x1b[?25h"; // cursor visible
