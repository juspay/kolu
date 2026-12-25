/**
 * `gracedDown` — a grace-windowed view of a boolean predicate: it tracks a
 * `source` accessor but DELAYS its rising edge, so a `false → true → false`
 * blink that resolves inside `ms` never shows as `true`, while a sustained
 * `true` does once the window elapses. The falling edge is INSTANT (no second
 * window on the way down).
 *
 * The motivating use is a full-screen "Disconnected" overlay over a transport's
 * instantaneous `down` status: a forced reconnect (a half-open watchdog
 * recovering, partysocket riding out a Wi-Fi roam) closes and reopens the socket
 * in well under a second, and flashing the alarm for that blink is noise — but
 * the status itself must stay instantaneous for the header dot and the heartbeat
 * gate, so the grace lives in a SEPARATE derived signal, not folded onto the
 * status. It is deliberately typed over a bare `boolean` predicate — NOT a
 * transport's `ConnectionStatus` (which lives downstream in `@kolu/surface-app`;
 * importing it here would invert the workspace dependency arrow) — so any source
 * that can express "is the thing I'd debounce currently true?" reuses it.
 *
 * Hand-rolled rather than `@solid-primitives/scheduled`'s `debounce`: that
 * debounces BOTH edges (we need an instant falling edge) and SSR-no-ops, so it is
 * not a drop-in. The timer is the asymmetry, owned here in one place.
 */

import {
  type Accessor,
  createEffect,
  createMemo,
  createSignal,
} from "solid-js";

/** A grace-windowed view of `source`: `true` only once `source()` has stayed
 *  `true` continuously for `ms`; back to `false` the instant `source()` drops.
 *  The result is DERIVED from `source` — a fall is a pure function of the
 *  source, so it lands in the SAME flush as the source coming up, never a pass
 *  later. The only state written is which down spell's window has run out; the
 *  timer that writes it is owned by an effect and disposed with its owner. Call
 *  under a reactive owner (a component / `createRoot`). */
export function gracedDown(
  source: Accessor<boolean>,
  ms: number,
): Accessor<boolean> {
  /** Equality-gated, so a `source` that re-emits `true` is not a change. */
  const down = createMemo(() => source());
  /** One identity per DOWN SPELL: a fresh token each time the source rises,
   *  and none while it is up. The window belongs to the spell it was armed in,
   *  so a blink that resolves inside `ms` can never show — its spell is gone. */
  const spell = createMemo<object | null>(() => (down() ? {} : null));
  /** The spell whose grace window has elapsed. */
  const [elapsed, setElapsed] = createSignal<object | null>(null);
  createEffect(spell, (now) => {
    if (now === null) return;
    const timer = setTimeout(() => setElapsed(now), ms);
    return () => clearTimeout(timer);
  });
  return () => {
    const now = spell();
    return now !== null && elapsed() === now;
  };
}
