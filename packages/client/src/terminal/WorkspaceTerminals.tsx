/** One terminal body per workspace tile. Layout shells provide destinations;
 *  changing desktop/touch shells moves the existing body without reattaching.
 *  A body exists only while its id has a settled pane: an id whose pane has
 *  not appeared or not settled yet (the canvas gates tiles behind async
 *  per-host facts; a boundary's fallback holds what is behind it) gets no
 *  body until it does, and the body ends when the pane goes, the workspace
 *  closes, or a host's ids leave. So a body is made after its pane is on the
 *  page.
 *
 *  THE SHELL THAT PLACES A BODY SAYS WHETHER IT CAN BE SEEN. A destination is
 *  registered with the accessor its shell already owns — the touch shells'
 *  "this is the active tile", the canvas's rect-against-the-camera — and the
 *  body reads it back through the registry, so swapping shells re-points the
 *  fact at the new shell's answer without the body re-mounting. There is
 *  exactly ONE place per shell that decides this; nothing here or in `App.tsx`
 *  re-derives it from global facts (which is what `visible={isDesktop() || …}`
 *  was: a second derivation that called every desktop tile visible and
 *  attached the lot — kolu#2362).
 *
 *  The shell also says whether its VIEW is the one in front (`viewShown`):
 *  the Conductor covers every shell without unmounting it, and a tile under
 *  it stays attached but states no size. Each shell answers from the same
 *  `Shown` accessor it is drawn in (`ui/shown.ts`). */
import type { TerminalId } from "kolu-common/surface";
import { createStore, For, Show, untrack } from "solid-js";
import { Portal, type JSX } from "@solidjs/web";
import { refOnSettled } from "../ui/refWithRelease";

/** What the shell that places a body says about it — one record, so two
 *  facts of one type can never be passed in each other's place. */
export interface TilePlacement {
  /** Can a user SEE it — what the pane turns into "attach / stop attaching". */
  readonly seen: () => boolean;
  /** Is the view the shell is drawn in the one in front — false while the
   *  Conductor covers it: the body stays attached, and states no size. */
  readonly viewShown: () => boolean;
  /** Is the box the shell put it in one the shell's layout DECIDED — what the
   *  pane turns into "may I measure". */
  readonly boxDecided: () => boolean;
}

/** A destination: where a body goes, and its shell's answers about it. One
 *  record so the facts can never disagree about which shell is live. */
interface Destination extends TilePlacement {
  readonly el: HTMLDivElement;
}

/** What a shell hands the outlet: a {@link TilePlacement} whose `boxDecided`
 *  may be left out by a shell that places one tile at a time, at the
 *  window's size, and so has no answer but yes. */
export type ShellPlacement = Omit<TilePlacement, "boxDecided"> &
  Partial<Pick<TilePlacement, "boxDecided">>;

export function WorkspaceTerminals(props: {
  ids: TerminalId[];
  renderBody: (id: TerminalId, placement: TilePlacement) => JSX.Element;
  children: (
    outlet: (id: TerminalId, placement: ShellPlacement) => JSX.Element,
  ) => JSX.Element;
}): JSX.Element {
  const [destinations, setDestinations] = createStore<
    Record<string, Destination | undefined>
  >({});
  /** Which slot element holds each id's destination. Plain, beside the store:
   *  the leave asks it, not the store, because a store read outside a
   *  computation answers the value before this flush's writes. Written only in
   *  a slot's settled step and in the undo that step returns, so it is paired
   *  like the store. */
  const placed = new Map<TerminalId, HTMLDivElement>();
  /** A shell's placement slot for one body. The slot enters the destinations
   *  once the scope that asked for the outlet has settled (the shell's own
   *  render owner, which is exactly as long as the slot lives), and leaves
   *  them in the undo that step returns. */
  const outlet = (id: TerminalId, placement: ShellPlacement) => {
    const slotRef = refOnSettled<HTMLDivElement>((el) => {
      placed.set(id, el);
      const destination: Destination = {
        el,
        seen: placement.seen,
        viewShown: placement.viewShown,
        boxDecided: placement.boxDecided ?? (() => true),
      };
      setDestinations((all) => {
        const held = all[id];
        if (held) Object.assign(held, destination);
        else all[id] = destination;
      });
      return () => {
        // The destination is deleted only while it is still THIS slot's. In
        // a shell swap the departing slot leaves first (the commit disposes
        // the branch it replaced) and the arriving slot enters after (its
        // settled step); both writes land before the next round computes, so
        // the body moves from the old element to the new one without ever
        // reading "none" (pinned by "keeps the body when the old shell's slot
        // leaves before the new shell's joins"). A departing slot whose
        // successor already entered (two shells overlapping across rounds)
        // finds another element here and leaves the destination alone.
        if (placed.get(id) !== el) return;
        placed.delete(id);
        setDestinations((all) => {
          delete all[id];
        });
      };
    });
    return <div class="flex flex-col h-full w-full min-h-0" ref={slotRef} />;
  };
  /** The body's live view of its CURRENT shell's answers. Read through the
   *  store (not captured), so a shell swap re-points them in place. A body with
   *  no destination is a body nobody is placing: not seen, not in front, and
   *  in nobody's layout. */
  const placementOf = (id: TerminalId): TilePlacement => ({
    seen: () => destinations[id]?.seen() ?? false,
    viewShown: () => destinations[id]?.viewShown() ?? false,
    boxDecided: () => destinations[id]?.boxDecided() ?? false,
  });
  return (
    <>
      {untrack(() => props.children(outlet))}
      <For each={props.ids}>
        {(id) => (
          // Non-keyed: a shell swap replaces the destination element within one
          // update, so the condition stays truthy and the same body moves. The
          // portal inserts the body straight into the outlet (Solid 2's
          // `Portal` adds no wrapper element), so the outlet's own flex column
          // is the box the body fills.
          <Show when={destinations[id]?.el}>
            <Portal mount={destinations[id]?.el}>
              {props.renderBody(id, placementOf(id))}
            </Portal>
          </Show>
        )}
      </For>
    </>
  );
}
