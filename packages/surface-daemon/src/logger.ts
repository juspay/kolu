/** The daemon spine reuses the workspace's leaf-safe structural logger type;
 * hosts still pass compatible loggers through unchanged. */
import type { Logger } from "@kolu/log";
export type { Logger } from "@kolu/log";

/** What a repeat of an object already being walked prints as. JSON has no
 *  cycles, and a logger must not throw on what it is handed. */
const CIRCULAR = "[Circular]";

/** A JSON-safe copy of `value`, walked ONCE with the objects on the CURRENT path.
 *
 *  - An `Error` keeps its own properties plus type, message, stack and cause —
 *    the four things `JSON.stringify` alone drops or flattens.
 *  - An object that refers back to one already on this path becomes
 *    {@link CIRCULAR}, so a looping `cause` chain or an own property pointing at
 *    its error logs one line instead of overflowing the stack.
 *  - Every object that carries no `toJSON` function is walked, class instances
 *    included. Only a value with its OWN serialization (a `Date`, a `Buffer`)
 *    is left for `JSON.stringify` — handing a class instance back unwalked is
 *    exactly how a self-reference reaches `JSON.stringify` and throws. */
function toJsonSafe(value: unknown, path: Set<object>): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (path.has(value)) return CIRCULAR;
  if (value instanceof Error) {
    path.add(value);
    const fields: Record<string, unknown> = {};
    for (const [key, own] of Object.entries(value)) {
      fields[key] = toJsonSafe(own, path);
    }
    fields.type = value.name;
    fields.message = value.message;
    fields.stack = value.stack;
    if (value.cause !== undefined) {
      fields.cause = toJsonSafe(value.cause, path);
    }
    path.delete(value);
    return fields;
  }
  // The one opt-out, and it is the value's own: `toJSON` means the value owns
  // its wire shape, and walking its properties would contradict it.
  if ("toJSON" in value && typeof value.toJSON === "function") return value;
  if (Array.isArray(value)) {
    path.add(value);
    const items = value.map((item) => toJsonSafe(item, path));
    path.delete(value);
    return items;
  }
  path.add(value);
  const fields: Record<string, unknown> = {};
  for (const [key, own] of Object.entries(value)) {
    fields[key] = toJsonSafe(own, path);
  }
  path.delete(value);
  return fields;
}

/** A {@link Logger} that writes one JSON object per line to **stderr** (time,
 *  level and message folded into the object), leaving stdout clean for a
 *  daemon's own machine-readable output. An `Error` in a field keeps its type,
 *  message, stack and own properties instead of collapsing to `{}`, and a value
 *  that refers back to one already on the path prints as `"[Circular]"` rather
 *  than throwing inside a daemon's liveness loop. The default a daemon bin hands
 *  to its spine — shared here so every `@kolu/surface-daemon` bin (padi, kaval,
 *  …) spells it once. */
export function stderrLogger(): Logger {
  const emit =
    (level: string) =>
    (obj: Record<string, unknown>, msg: string): void => {
      const path = new Set<object>([obj]);
      const fields: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(obj)) {
        fields[key] = toJsonSafe(value, path);
      }
      process.stderr.write(
        `${JSON.stringify({ time: Date.now(), ...fields, level, msg })}\n`,
      );
    };
  return {
    debug: emit("debug"),
    info: emit("info"),
    warn: emit("warn"),
    error: emit("error"),
  };
}
