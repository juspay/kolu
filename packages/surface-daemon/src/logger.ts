/** The daemon spine reuses the workspace's leaf-safe structural logger type;
 * hosts still pass compatible loggers through unchanged. */
import type { Logger } from "@kolu/log";
export type { Logger } from "@kolu/log";

/** A {@link Logger} that writes one JSON object per line to **stderr** (time,
 *  level and message folded into the object), leaving stdout clean for a
 *  daemon's own machine-readable output. An `Error` in a field keeps its type,
 *  message, stack and own properties instead of collapsing to `{}`. The default
 *  a daemon bin hands to its spine — shared here so every `@kolu/surface-daemon`
 *  bin (padi, kaval, …) spells it once. */
export function stderrLogger(): Logger {
  const withErrors = (_key: string, value: unknown): unknown =>
    value instanceof Error
      ? {
          ...value, // own props such as errno / code / syscall
          type: value.name,
          message: value.message,
          stack: value.stack,
          ...(value.cause === undefined ? {} : { cause: value.cause }),
        }
      : value;
  const emit =
    (level: string) =>
    (obj: Record<string, unknown>, msg: string): void => {
      process.stderr.write(
        `${JSON.stringify({ time: Date.now(), ...obj, level, msg }, withErrors)}\n`,
      );
    };
  return {
    debug: emit("debug"),
    info: emit("info"),
    warn: emit("warn"),
    error: emit("error"),
  };
}
