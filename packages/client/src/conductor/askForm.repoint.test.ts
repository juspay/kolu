/** A QUESTION ANSWERS FOR THE ROW IT IS DRAWING NOW.
 *
 *  `seededChips` publishes the default a drawn question opens on, addressed
 *  by `(ask, field)`. The address used to be read ONCE, with `untrack`, on the
 *  grounds that a drawn question is one field of one form for as long as it is
 *  on screen — but a question is handed its ask and its field as props, and a
 *  list drawn without a key on them (`ConductorTranscript`'s rows) points a
 *  mounted question at another row instead of building a new one. A captured
 *  address then answers for the row the question LEFT and says nothing about
 *  the one it draws.
 *
 *  The registration is also module state four faces read, so it is made from
 *  `onSettled` under the question's owner rather than from its body, where it
 *  needed `{ ownedWrite: true }` to be legal. Three re-points, the real
 *  `draftOf`/`typedDraftOf` readers, and an empty diagnostics drain. */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import { Option } from "effect";
import type { Recalled } from "kolu-work";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, expect, it } from "vitest";
import { draftOf, seededChips, typedDraftOf } from "./askForm";

const diagnostics = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

const FIELD = "mode";
const picked = (value: string): Option.Option<Recalled> =>
  Option.some({ value, chosen: "picked" });

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  flush();
  takeSolidDiagnostics();
});

it("moves its published default when the question is re-pointed", () => {
  takeSolidDiagnostics();
  const [ask, setAsk] = createSignal("ask-one");
  const chips = createRoot((disposeRoot) => {
    dispose = disposeRoot;
    return seededChips(
      ask,
      () => FIELD,
      () => [
        { value: "full", chosen: "picked" as const },
        { value: `for-${ask()}`, chosen: "picked" as const },
      ],
      () => picked(`for-${ask()}`),
    );
  });
  flush();

  // The row's own default leads the options drawn…
  expect(chips().map((one) => one.value)).toEqual(["for-ask-one", "full"]);
  expect(draftOf("ask-one", FIELD)).toEqual(["for-ask-one"]);
  expect(diagnostics()).toEqual([]);

  // The list hands this question another row — three times, because the
  // defect survives any number of them.
  for (const next of ["ask-two", "ask-three", "ask-four"]) {
    const previous = ask();
    setAsk(next);
    flush();
    // The question answers for the row it draws…
    expect(draftOf(next, FIELD)).toEqual([`for-${next}`]);
    // …and no longer for the one it left.
    expect(draftOf(previous, FIELD)).toEqual([]);
    expect(diagnostics()).toEqual([]);
  }
});

it("takes its default away with the question", () => {
  takeSolidDiagnostics();
  const [ask] = createSignal("ask-gone");
  const disposeRoot = createRoot((d) => {
    seededChips(
      ask,
      () => FIELD,
      () => [],
      () => picked("remembered"),
    );
    return d;
  });
  flush();
  expect(draftOf("ask-gone", FIELD)).toEqual(["remembered"]);
  // A typed default is a different question's answer, not this one's.
  expect(typedDraftOf("ask-gone", FIELD)).toEqual([]);

  disposeRoot();
  flush();
  expect(draftOf("ask-gone", FIELD)).toEqual([]);
  expect(diagnostics()).toEqual([]);
});
