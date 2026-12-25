// @vitest-environment happy-dom
/**
 * ONE FORM GOES AND THE SAME FORM COMES, IN ONE FLUSH.
 *
 * Unpicking a work swaps its card for the board: the picked card's form is
 * drawn under a `<Show>` that hands it the work through an accessor, and the
 * board's form for the SAME ask is drawn in the same flush that accessor goes
 * stale. A form that asks anything of the departing one reads that accessor
 * after its condition has gone false, which Solid refuses — and the whole page
 * went down with it.
 *
 * Here the two forms swap three times each way. Every time, the form now on
 * screen opens on what this person chose last time, its Answer is live, and
 * Solid reports nothing.
 */

import { takeSolidDiagnostics } from "@kolu/solid-test-setup/setup";
import type { Asked, Decision, Work, WorkId, WorkMode } from "kolu-work";
import { WORK_MODES } from "kolu-work";
import { createSignal, flush, Show } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("./useConductor", () => ({
  useConductor: () => ({ answerWork: vi.fn() }),
}));
vi.mock("./workFile", () => ({
  workFileName: (path: string) => path.split("/").pop() ?? path,
}));
vi.mock("../agents/useAgentDistro", () => ({
  agentDistroListing: () => ({ kind: "available", harnesses: [] }),
}));
vi.mock("../wire", () => ({ padiRpcOf: () => ({}) }));

const [works, setWorks] = createSignal<ReadonlyMap<WorkId, Work>>(new Map());
vi.mock("./useWorks", async () => {
  // `await import`: a mock factory is hoisted above this file's imports, so
  // the fold it builds on has to be reached inside it.
  const { setupAnswersOf } = await import("kolu-work");
  return {
    useWorkMap: () => works,
    useSetupAnswers: () => () =>
      [...works().values()].flatMap((record) => setupAnswersOf(record)),
  };
});

import { Shown } from "../ui/shown";
import { forgetAskDraft } from "./drafts";
import WorkQuestion from "./WorkQuestion";

const ASK = "ask-1";
const REPOINTED = ["ask-a", "ask-b", "ask-c", "ask-d"] as const;
const ID = "branch:local/src/now" as WorkId;
const AT = "2026-01-01T00:00:00.000Z";

const modeAsked = (
  id: string,
  ask: string = ASK,
): Extract<Asked, { readonly key: "mode" }> => ({
  kind: "asked",
  id,
  ask,
  at: AT,
  topic: "setup",
  key: "mode",
  options: [...WORK_MODES],
  question: "Which mode?",
});

const modeAnswered = (id: string, value: WorkMode): Decision => ({
  ...modeAsked(id),
  ask: `${id}-ask`,
  kind: "settled",
  answer: { how: "answered", at: AT, from: "card", value },
});

const workOf = (branch: string, decisions: readonly Decision[]): Work => ({
  key: {
    kind: "branch",
    host: "local",
    repo: "/src/kolu",
    branch,
    repoBy: { kind: "git" },
  },
  title: `work on ${branch}`,
  startedAt: AT,
  decisions,
  events: [],
  state: { kind: "open" },
  worktree: { kind: "unread" },
});

const drain = (): string[] =>
  takeSolidDiagnostics().map(
    (event) => `[${event.severity}] ${event.code} ${event.message}`,
  );

let dispose: (() => void) | undefined;
let root: HTMLElement | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  root?.remove();
  root = undefined;
  forgetAskDraft(ASK);
  for (const ask of REPOINTED) forgetAskDraft(ask);
  setWorks(new Map());
});

it("opens the form that comes on what was chosen last, every swap", () => {
  setWorks(
    new Map([
      [
        "branch:local/src/before" as WorkId,
        workOf("before", [modeAnswered("p-mode", "trivial")]),
      ],
    ]),
  );
  const work = workOf("now", [modeAsked("ask-mode")]);
  const [picked, setPicked] = createSignal<Work | undefined>(work);
  const el = document.createElement("div");
  document.body.append(el);
  root = el;
  dispose = render(
    () => (
      <Shown value={() => true}>
        <Show
          when={picked()}
          fallback={<WorkQuestion work={work} id={ID} ask={ASK} from="card" />}
        >
          {(one) => <WorkQuestion work={one()} id={ID} ask={ASK} from="card" />}
        </Show>
      </Shown>
    ),
    el,
  );
  flush();

  const selected = (): string[] =>
    [
      ...el.querySelectorAll(
        '[data-testid="conductor-ask-option"][data-field="ask-mode"][data-active]',
      ),
    ].map((one) => one.getAttribute("data-value") ?? "");
  const answerLive = (): boolean =>
    el.querySelector<HTMLButtonElement>('[data-testid="conductor-ask-submit"]')
      ?.disabled === false;

  expect(selected()).toEqual(["trivial"]);
  expect(answerLive()).toBe(true);
  expect(drain()).toEqual([]);

  for (let round = 0; round < 3; round += 1) {
    // The picked card goes; the board's form for the same ask comes.
    setPicked(undefined);
    flush();
    expect(selected()).toEqual(["trivial"]);
    expect(answerLive()).toBe(true);
    expect(drain()).toEqual([]);

    // ... and back.
    setPicked(work);
    flush();
    expect(selected()).toEqual(["trivial"]);
    expect(answerLive()).toBe(true);
    expect(drain()).toEqual([]);
  }
});

/** The mode this person is selected on in the field `field`. */
const selectedIn = (el: HTMLElement, field: string): string[] =>
  [
    ...el.querySelectorAll(
      `[data-testid="conductor-ask-option"][data-field="${field}"][data-active]`,
    ),
  ].map((one) => one.getAttribute("data-value") ?? "");

it("answers for the ask it is drawing now, re-pointed three times", () => {
  // A list drawn without a key on the ask points a MOUNTED form at another
  // row instead of building a new one. The form must then answer for the ask
  // it draws: that ask's questions, each on its own default — and the pick
  // made in the ask it left stays with that ask.
  setWorks(
    new Map([
      [
        "branch:local/src/before" as WorkId,
        workOf("before", [modeAnswered("p-mode", "trivial")]),
      ],
    ]),
  );
  const work = workOf(
    "now",
    REPOINTED.map((ask) => modeAsked(`${ask}-mode`, ask)),
  );
  const [ask, setAsk] = createSignal<string>(REPOINTED[0]);
  const el = document.createElement("div");
  document.body.append(el);
  root = el;
  dispose = render(
    () => (
      <Shown value={() => true}>
        <WorkQuestion work={work} id={ID} ask={ask()} from="card" />
      </Shown>
    ),
    el,
  );
  flush();
  expect(selectedIn(el, "ask-a-mode")).toEqual(["trivial"]);

  // A pick in the first ask — touched, so no longer its default.
  el.querySelector<HTMLElement>(
    '[data-testid="conductor-ask-option"][data-field="ask-a-mode"][data-value="full"]',
  )?.click();
  flush();
  expect(selectedIn(el, "ask-a-mode")).toEqual(["full"]);

  for (const next of REPOINTED.slice(1)) {
    const left = ask();
    setAsk(next);
    flush();
    expect(selectedIn(el, `${next}-mode`)).toEqual(["trivial"]);
    expect(selectedIn(el, `${left}-mode`)).toEqual([]);
    expect(drain()).toEqual([]);
  }

  setAsk(REPOINTED[0]);
  flush();
  expect(selectedIn(el, "ask-a-mode")).toEqual(["full"]);
  expect(drain()).toEqual([]);
});
