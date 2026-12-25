/** WHAT A FAILED REAL PATH MEANS — the one statement of the rule every reader
 *  of a folder makes before it compares paths.
 *
 *  A path that is not there (`ENOENT`, `ENOTDIR`) is GONE: nothing is in it,
 *  and a caller may treat it as empty. Any other failure — a permission, a
 *  loop, a mount that went away — is UNKNOWN: kolu could not look, which is a
 *  different fact and must never be read as "nothing is there". Two readers
 *  (`readProcessesInside` and padi's worktree check) used to spell this rule
 *  each; it lives here so they cannot drift. */

export type PathAbsence = "gone" | "unknown";

export function pathAbsenceOf(error: unknown): PathAbsence {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR" ? "gone" : "unknown";
}
