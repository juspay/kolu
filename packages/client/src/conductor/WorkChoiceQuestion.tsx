/** THE TWO SETUP QUESTIONS KOLU DRAWS THE OPTIONS FOR — which harness a role
 *  runs, and which model that harness runs — as the form draws them.
 *
 *  The asker cannot offer these ({@link KOLU_CHOICE_KEYS}: their decisions
 *  have nowhere to put options), and for one reason: the answers are facts
 *  about THIS kolu and THIS work's host, not about the conversation that
 *  opened the work. So:
 *
 *   - A HARNESS is one of the harnesses this kolu's build carries — the
 *     agent-distro listing, named with the title people know it by. A kolu
 *     built without agent-distro carries none, and says so rather than
 *     offering a box to type into: there is nothing it could start.
 *
 *   - A MODEL is a model OF a harness, so the question waits for one, and
 *     then ASKS THE HOST, live, through its own padi
 *     (`agentDistro.models`) — never a list kolu stored, which would be a
 *     list that goes stale the day that machine's agents update. The answer
 *     is one of three, and all three are kept apart on screen: the ids the
 *     harness listed, `unlisted` (a harness with no way to list them — the
 *     model is whatever the person names, and what they have named before is
 *     offered), or `unavailable`: the host could not list them just now, and
 *     says so IN ITS OWN WORDS — and beside those words the person gets what
 *     an unlisted harness gets, the models used before and a box to type
 *     one, so they can still choose, knowing the list was not read. A
 *     failure is never an empty menu: "this harness offers nothing" and "we
 *     could not ask" are different things to a person deciding what to run.
 *
 *  FOUR STATES, ONE FACE EACH. A question is unasked (no harness, or no
 *  checkout, with why), loading (the ask is out, and since when), loaded (the
 *  list), or failed (the host's own words, beside what can still be chosen).
 *  The loading face says what is asked, marks the wait busy and counts the
 *  seconds from the ask's own stamp; a failed list is still answerable.
 *
 *  EACH ANSWER SAYS HOW IT WAS CHOSEN. A chip from the host's list is a
 *  pick; a model in the box is typed, and is sent as typed; a model used
 *  before comes back as it was chosen then — a typed one into the box.
 *
 *  STATE AND DRAWING ARE SPLIT. {@link createChoiceField} is the question's
 *  state — what it offers, the harness beside it, the default it opens on —
 *  and the form builds one per open question in the question's own row
 *  (`WorkQuestion.tsx`), because the form's Answer fold reads the default too
 *  and must never ask another form for it. The component only draws a field.
 *
 *  The host read is owned by the field's row, and each run of its memo owns
 *  the call it made: a question that goes off screen ends its in-flight call,
 *  and a harness, folder or host changed in the same form ends the ask it
 *  replaces as the new one is made ({@link harnessForModel} is what reads the
 *  pair out of the draft). Ending the call interrupts it on the host too — its
 *  shell read and its list run end with it (see `models` in
 *  {@link createChoiceField}).
 */

import type { AgentModelList, AgentModels } from "@kolu/agent-distro/models";
import type { AgentModelListFrame } from "@kolu/padi-client/surface";
import type { Subscription } from "@kolu/surface/solid";
import { toError } from "@kolu/surface/run-stream";
import { Option } from "effect";
import { decodeHostKey } from "kolu-common/hostKey";
import {
  type Chosen,
  harnessForModel,
  hostOf,
  isAsked,
  type KoluChoice,
  type ModelChoices,
  modelNotOffered,
  type Recalled,
  roleOfKey,
  type SentAnswer,
  type SetupKey,
  setupKeyOf,
  type SetupMemory,
  unofferedWhy,
  type Work,
} from "kolu-work";
import {
  type Accessor,
  type Component,
  createMemo,
  createRoot,
  createSignal,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { agentDistroListing } from "../agents/useAgentDistro";
import { getClockNow } from "../time/clock";
import { elapsedSince } from "../time/duration";
import { useShownClock } from "../ui/shown";
import { padiMap } from "../wire";
import AskOptions, { type AskOption } from "./AskOptions";
import {
  askChips,
  draftOf,
  forgetAskFields,
  pickOnly,
  sameStanding,
  typedDraftOf,
  typeOnly,
} from "./askForm";
import { STATUS_DOT } from "./terminalStatus";

/** One option as this question draws it — and how answering with it is
 *  chosen: a pick, or a model typed before, which goes back in the box. */
interface Choice extends AskOption {
  readonly chosen: Chosen;
}

/** A choice that is its own name. */
const choiceOf = (value: string, chosen: Chosen): Choice => ({
  value,
  note: "",
  chosen,
});

/** WHAT A QUESTION IS DOING, as it stands. Four states, each its own face:
 *  nothing was asked (and why), the ask is on its way (what, and since when),
 *  the list, or a host that could not read one. One sum rather than a nullable
 *  list or a flag, because they are different things to be told. */
type Offer =
  | {
      readonly kind: "unasked";
      /** Nothing was asked: no harness is named, or there is no checkout. */
      readonly why: "no-harness" | "no-checkout";
      /** The words the face draws — why nothing was asked. */
      readonly words: string;
    }
  | {
      readonly kind: "loading";
      /** What is being asked, in the words the face draws. */
      readonly words: string;
      /** WHEN IT WAS ASKED, ISO — stamped where the ask was made, off the
       *  app's clock. The view counts from this; it never reads the clock to
       *  decide when the ask started. */
      readonly since: string;
    }
  | {
      readonly kind: "loaded";
      /** WHETHER THIS LIST IS FRESH: just read, or the last one remembered
       *  and being checked. A named field rather than a boolean, because the
       *  view draws a check that is running (with its own seconds) and no mark
       *  once it has landed — and the list must stay the same subtree either
       *  way, so a landing does not rebuild the chips. */
      readonly fresh:
        | { readonly kind: "just-read" }
        | { readonly kind: "checking"; readonly since: string };
      /** What this list is OF — the harness, for a model: the word the rule
       *  that judges a typed model reads it by ({@link modelNotOffered}). */
      readonly context: string;
      readonly options: ReadonlyArray<Choice>;
      /** What the list is the offer OF, as the rule that judges an answer
       *  reads it ({@link modelNotOffered}): a harness question offers the
       *  harnesses by name; `unlisted` is the harness that cannot list its
       *  models — any model id may be typed instead. A list that WAS read is
       *  never `unavailable`. */
      readonly offered: AgentModelList;
      /** What to say when the list is empty — the host answered, and the
       *  answer was nothing. */
      readonly empty: string;
    }
  | {
      readonly kind: "failed";
      /** THE HOST'S OWN WORDS: the list could not be read. Held once; the
       *  drawing makes the `unavailable` offer from them. */
      readonly why: string;
      readonly context: string;
      /** What can still be chosen: the models used before with this harness. */
      readonly options: ReadonlyArray<Choice>;
      readonly empty: string;
    };

/** WHERE AND WHAT A MODEL QUESTION IS ASKED OF — the harness it is a model
 *  of, the checkout to ask it in, and the host that runs it. */
interface Where {
  readonly harness: string;
  readonly cwd: string;
  readonly host: string;
}

/** ... and that, or nothing to ask of, WITH WHY: a harness question (and a
 *  model question nobody has named a harness for) asks nothing because there
 *  is no harness, and a watch asks nothing because there is no checkout to
 *  ask it in. The reason travels in the subject so that the host read and
 *  every word drawn beside it are said from one value. An ASK also carries
 *  when it was made: the subject is the value that starts one, and a stamp
 *  beside it — not in the view — is what a remounted view reads. */
type Subject =
  | { readonly kind: "unasked"; readonly why: "no-harness" }
  | {
      readonly kind: "unasked";
      readonly why: "no-checkout";
      readonly harness: string;
    }
  | {
      readonly kind: "asked";
      readonly since: string;
      readonly where: Where;
    };

const BOX_CLASS =
  "mt-1.5 w-full rounded-md border border-edge-bright bg-surface-0 px-2 py-1 text-fg outline-none focus:border-accent";

const LINE_CLASS = "mt-1.5 m-0 text-fg-3";

/** THE APP'S CLOCK, READ ONCE — never subscribed. An ask is stamped with when
 *  it started; the seconds that pass belong to the view that counts them,
 *  never to the state that made the ask. */
const stamp = (): string => new Date(untrack(getClockNow())).toISOString();

/** Whether this question takes a model typed into a box: a harness that
 *  cannot list, or a host that could not list just now. */
const takesTyped = (offered: ModelChoices): boolean =>
  offered.kind !== "listed";

/** WHAT KOLU'S OWN HARNESS LISTING IS, as a value — with no wait's stamp in
 *  it: the stamp belongs to a row that draws the wait, not to the listing. */
type HarnessListing =
  | { readonly kind: "loading" }
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "carried";
      readonly harnesses: ReadonlyArray<{
        readonly name: string;
        readonly title: string;
      }>;
    };

const harnessListing = (): HarnessListing => {
  const listing = agentDistroListing();
  if (listing === undefined) return { kind: "loading" };
  if (listing.kind === "unavailable") return { kind: "unavailable" };
  return { kind: "carried", harnesses: listing.harnesses };
};

/** WHAT A LISTING THAT HAS ARRIVED OFFERS — the loaded arm, or none while it
 *  is still on its way. A pure function of the listing, so the default below
 *  reads it without inventing a wait. */
const harnessLoaded = (
  listing: Exclude<HarnessListing, { readonly kind: "loading" }>,
): Extract<Offer, { readonly kind: "loaded" }> =>
  listing.kind === "unavailable"
    ? {
        kind: "loaded",
        fresh: { kind: "just-read" },
        context: "unavailable",
        options: [],
        offered: { kind: "listed", ids: [] },
        empty:
          "This kolu was built without agent-distro: it carries no agent to run.",
      }
    : {
        kind: "loaded",
        fresh: { kind: "just-read" },
        context: "listing",
        options: listing.harnesses.map((one) => ({
          value: one.name,
          note: one.title,
          chosen: "picked",
        })),
        offered: {
          kind: "listed",
          ids: listing.harnesses.map((one) => one.name),
        },
        empty: "",
      };

/** A HARNESS QUESTION'S OFFER: its own listing, and — while the listing is
 *  still arriving — the stamp of this row's wait. Only a harness row asks for
 *  this, and a harness row made its stamp when it was built: an absent one is
 *  a wiring bug, not a state to draw. */
const harnessOffer = (since: string | undefined): Offer => {
  const listing = harnessListing();
  if (listing.kind !== "loading") return harnessLoaded(listing);
  if (since === undefined)
    throw new Error("a harness question was drawn without its wait's stamp");
  return {
    kind: "loading",
    words: "Reading the harnesses kolu carries…",
    since,
  };
};

/** What this person answered last, if it is still something they can answer
 *  under `offer`, as it was chosen: a pick that is still drawn (or, with no
 *  list to hold it to, still a model id), or a typed model where there is a
 *  box to put it back in (words saved as a model before kolu drew these
 *  options are not put back under their hands). */
const standingIn = (
  offer: Offer,
  last: Option.Option<Recalled>,
): Option.Option<Recalled> => {
  // Only an arm with something to choose from has a default to hold to.
  if (offer.kind !== "loaded" && offer.kind !== "failed") return Option.none();
  const offered: ModelChoices =
    offer.kind === "loaded"
      ? offer.offered
      : { kind: "unavailable", why: offer.why };
  return Option.filter(
    last,
    (want) =>
      (want.chosen === "picked" || takesTyped(offered)) &&
      Option.isNone(modelNotOffered(want.value, want.chosen, offered)),
  );
};

/** THE DEFAULT A HARNESS QUESTION OPENS ON — a pure function of its key, the
 *  memory and the listing, so the model question beside it reads the same
 *  answer the harness question itself opens on without asking that row. A
 *  listing still on its way has no default to read. */
const harnessStanding = (
  key: SetupKey,
  memory: SetupMemory,
): Option.Option<Recalled> => {
  const listing = harnessListing();
  return listing.kind === "loading"
    ? Option.none()
    : standingIn(harnessLoaded(listing), memory.last(key, Option.none()));
};

/** ONE KOLU-CHOICE QUESTION'S STATE, as its form's row holds it. */
export interface ChoiceField {
  /** Which half of a role's setup this is. */
  readonly what: Accessor<"harness" | "model">;
  /** What there is to pick, as the question stands. */
  readonly offer: Accessor<Offer>;
  /** The harness this model is for; none for a harness question. */
  readonly harness: Accessor<Option.Option<string>>;
  /** The default the question opens on ({@link standingIn}). */
  readonly standing: Accessor<Option.Option<Recalled>>;
  /** The model questions beside this harness that are still being asked. */
  readonly modelsBeside: Accessor<ReadonlyArray<string>>;
  /** What this person answered this before, most recent first. */
  readonly usedValues: Accessor<ReadonlyArray<string>>;
  /** Start a new check of the current list (the "Ask again" control). */
  readonly askAgain: () => void;
  /** A drafted model the last read no longer offers, if it was cleared. */
  readonly cleared: Accessor<string | undefined>;
}

/** BUILD ONE QUESTION'S STATE. Called in the form's row for the question, so
 *  everything here is owned by that row and goes with it. */
export function createChoiceField(input: {
  readonly work: Accessor<Work>;
  /** The ask this question is part of — the form the harness beside it is
   *  being answered in. */
  readonly ask: Accessor<string>;
  readonly decision: KoluChoice;
  /** What this person chose before, read off the saved works by the form —
   *  one reading for every question in it. */
  readonly memory: Accessor<SetupMemory>;
}): ChoiceField {
  const { work, ask, decision, memory } = input;
  /** Which half of a role's setup this is — every kolu-choice key names a
   *  role and one of its two. */
  const what = (): "harness" | "model" => roleOfKey(decision.key).what;

  /** WHEN THIS ROW STARTED WAITING for kolu's own harness listing — only a
   *  harness row draws that wait, so only it stamps. A model row never reads
   *  this. The app's clock, read once: a later second is the view's to count. */
  const harnessSince = what() === "harness" ? stamp() : undefined;

  /** This form's answer to THE ONE QUESTION {@link harnessForModel} reads —
   *  this role's harness — as it stands: answered beside this question
   *  before it is sent, and the one it OPENS on while nobody has touched it.
   *
   *  ONLY that key, and its default as the pure {@link harnessStanding}: a
   *  model question reads this, a harness question does not, and neither
   *  reads another question's row — so the graph runs one way and two model
   *  questions drawn together (`full` mode) cannot each be a source of the
   *  other's {@link harness} memo. */
  const drafted = (): ReadonlyMap<string, SentAnswer> => {
    const key = setupKeyOf(roleOfKey(decision.key).role, "harness");
    const values = new Map<string, SentAnswer>();
    for (const one of work().decisions)
      if (
        one.ask === ask() &&
        one.topic === "setup" &&
        Option.contains(key, one.key)
      )
        values.set(
          one.id,
          draftOf(ask(), one.id, harnessStanding(one.key, memory())),
        );
    return values;
  };

  /** THE MODEL QUESTIONS BESIDE THIS HARNESS that are still being asked —
   *  what a harness pressed here takes with it, since a model is a model of
   *  one harness. */
  const modelsBeside = (): ReadonlyArray<string> => {
    const key = setupKeyOf(roleOfKey(decision.key).role, "model");
    return work()
      .decisions.filter(
        (one) =>
          one.ask === ask() &&
          one.topic === "setup" &&
          isAsked(one) &&
          Option.contains(key, one.key),
      )
      .map((one) => one.id);
  };

  /** The harness this model is for — read by the host call, by the memory
   *  lookup and by the words on screen. None for a harness question, which
   *  is not of anything, and for a model nobody has named a harness for. */
  const harness = createMemo(
    () =>
      what() === "model"
        ? harnessForModel(work(), ask(), decision.key, drafted())
        : Option.none<string>(),
    // BY VALUE: every keystroke in the form re-reads the draft, and a fresh
    // `Option` of the same harness is not news — re-asking the host for it
    // would drop the list back to loading under the person typing.
    { equals: Option.makeEquivalence((a: string, b: string) => a === b) },
  );

  /** WHERE KOLU ASKS FROM — the work's own repository. A watch has none: it
   *  is a terminal somebody pointed kolu at rather than a branch, so there is
   *  no checkout to ask a harness what it offers in. */
  const repo = createMemo(() => {
    const key = work().key;
    return key.kind === "branch"
      ? Option.some(key.repo)
      : Option.none<string>();
  });

  /** THE HOST THIS WORK LIVES ON — a string, so a fresh record around the same
   *  work is not news. Read by {@link subject} and by no other reactive
   *  reader. */
  const host = createMemo(() => hostOf(work()));

  /** WHAT THIS QUESTION IS BEING ASKED OF — the harness, the checkout and the
   *  host, or nothing to ask of and why, and WHEN an ask was made. Compared by
   *  value (the stamp is not part of the comparison: a new stamp beside the
   *  same question is not a new question) for the same reason as
   *  {@link harness}, and ONE value rather than a nullable because it is the
   *  model read's ONLY source: a read of anything else — the work's record,
   *  which is new whenever any event, decision, state or worktree of the work
   *  moves — would ask the host again for a question that did not change. The
   *  stamp is taken HERE, where the ask is made, so a remounted view reads
   *  the ask's own time rather than starting a clock of its own. */
  const subject = createMemo<Subject>(
    () => {
      const one = Option.getOrUndefined(harness());
      if (one === undefined) return { kind: "unasked", why: "no-harness" };
      const cwd = Option.getOrUndefined(repo());
      if (cwd === undefined)
        return { kind: "unasked", why: "no-checkout", harness: one };
      return {
        kind: "asked",
        since: stamp(),
        where: { harness: one, cwd, host: host() },
      };
    },
    {
      equals: (a, b) =>
        a.kind === "asked"
          ? b.kind === "asked" &&
            a.where.harness === b.where.harness &&
            a.where.cwd === b.where.cwd &&
            a.where.host === b.where.host
          : b.kind === "unasked" &&
            a.why === b.why &&
            (a.why === "no-harness" ||
              (b.why === "no-checkout" && a.harness === b.harness)),
    },
  );

  /** The models this person ran `harness` on before, each as it was chosen
   *  then — what a question with no list to pick from offers. */
  const usedBefore = (harness: string): ReadonlyArray<Choice> =>
    memory()
      .modelsUsed(harness)
      .map((one) => choiceOf(one.value, one.chosen));

  /** THE FORM'S LIVE MODEL LIST — padi's own stream for this question. One
   *  subscription per row: it opens on the host's remembered list (if any),
   *  starts a check, and ends with the row, which is the last asker leaving.
   *  "Ask again" disposes it and opens a fresh one, which starts a new check.
   *  The list itself is padi's to remember; nothing is kept here. */
  let currentSub: Subscription<AgentModelListFrame> | undefined;
  let closeStream: (() => void) | undefined;
  /** A new subscription, and a version it replaces — the version is what the
   *  offer reads, so "Ask again" moves it without copying the stream into
   *  another signal. */
  const [reopened, setReopened] = createSignal(0);
  const openStream = (): void => {
    closeStream?.();
    // The host is part of the work's key and cannot change under a row; read
    // it once, untracked, because a subscription is not a tracked read.
    const target = untrack(host);
    const opened = createRoot((dispose) => ({
      sub: padiMap
        .entry(decodeHostKey(target))
        .streams.agentDistroModelList.use(
          () => {
            const one = subject();
            return one.kind === "asked"
              ? { harness: one.where.harness, cwd: one.where.cwd }
              : null;
          },
          // The offer draws the stream's error itself (`error()` below); this
          // hook's own policy has nothing to add.
          { onError: () => undefined },
        ),
      dispose,
    }));
    currentSub = opened.sub;
    closeStream = opened.dispose;
  };
  openStream();
  onCleanup(() => closeStream?.());

  /** ASK AGAIN — the one refresh. A fresh subscription starts a new check,
   *  which padi shares with every other asker of the question. */
  const askAgain = (): void => {
    openStream();
    setReopened((was) => was + 1);
  };

  const askingOffer = (named: string, since: string): Offer => ({
    kind: "loading",
    words: `Asking what ${named} offers here…`,
    since,
  });

  const listOffer = (
    named: string,
    models: AgentModels,
    fresh: Extract<Offer, { readonly kind: "loaded" }>["fresh"],
  ): Offer => {
    const unlisted = models.models.kind === "unlisted";
    return {
      kind: "loaded",
      fresh,
      context: named,
      options: unlisted
        ? usedBefore(named)
        : models.models.ids.map((id) => choiceOf(id, "picked")),
      offered: models.models,
      empty: unlisted
        ? `${named} cannot list its models — type the one to run.`
        : `${named} lists no models on this host.`,
    };
  };

  const failedOffer = (named: string, why: string): Offer => ({
    kind: "failed",
    why,
    context: named,
    options: usedBefore(named),
    empty: `No model was run with ${named} before — type the one to run.`,
  });

  /** THE MODEL QUESTION'S OFFER, from {@link subject} and the one stream: the
   *  host's live answer for that question. A frame not yet arrived is the
   *  loading face; a remembered list being checked is inside `loaded`, so its
   *  chips are the same nodes when the check lands. */
  const modelOffer = (): Offer => {
    const one = subject();
    if (one.kind === "unasked")
      return {
        kind: "unasked",
        why: one.why,
        words:
          one.why === "no-harness"
            ? "Choose the harness first — a model is a model of one."
            : `This work watches a terminal, so there is no checkout to ask ${one.harness} what it offers in.`,
      };
    const named = one.where.harness;
    reopened();
    const sub = currentSub;
    const link = sub?.error();
    if (link !== undefined) return failedOffer(named, toError(link).message);
    const latest = sub?.();
    if (latest === undefined || latest.kind === "asking")
      return askingOffer(named, one.since);
    if (latest.kind === "checking")
      return listOffer(named, latest.models, {
        kind: "checking",
        since: one.since,
      });
    if (latest.kind === "read")
      return listOffer(named, latest.models, { kind: "just-read" });
    return failedOffer(named, latest.why);
  };

  /** Read by the drawing and by the default, so it is a memo. */
  const offer = createMemo(() =>
    what() === "harness" ? harnessOffer(harnessSince) : modelOffer(),
  );

  /** The default this question opens on — read by its chips, its box and the
   *  form's Answer fold. Gated by value: the memory mints a fresh record per
   *  run. */
  const standing = createMemo(
    () => standingIn(offer(), memory().last(decision.key, harness())),
    { name: "choiceField.standing", equals: sameStanding },
  );

  /** A DRAFTED PICK THE NEW LIST NO LONGER OFFERS is no longer the answer,
   *  and the question says which model went. Derived, never written: a landed
   *  list is not a reason to edit what the person typed, only to stop drawing
   *  it as their answer. */
  const cleared = createMemo(() => {
    if (what() !== "model") return undefined;
    const one = offer();
    if (one.kind !== "loaded" || one.fresh.kind !== "just-read")
      return undefined;
    const picked = draftOf(ask(), decision.id, standing())[0];
    if (picked === undefined) return undefined;
    const ids = one.offered.kind === "listed" ? one.offered.ids : null;
    return ids !== null && !ids.includes(picked) ? picked : undefined;
  });

  /** WHAT THIS PERSON ANSWERED THIS BEFORE, most recent first — what a long
   *  list rests on: every model they ran this harness on, or the harness
   *  they last chose for this role. */
  const usedValues = (): ReadonlyArray<string> =>
    Option.match(harness(), {
      onSome: (one) => usedBefore(one).map((model) => model.value),
      onNone: () =>
        Option.match(memory().last(decision.key, Option.none()), {
          onSome: (last) => [last.value],
          onNone: () => [],
        }),
    });

  return {
    what,
    offer,
    harness,
    standing,
    modelsBeside,
    usedValues,
    askAgain,
    cleared,
  };
}

/** ONE KOLU-CHOICE QUESTION, DRAWN — the field is its state
 *  ({@link createChoiceField}); this draws it and takes its presses. */
const WorkChoiceQuestion: Component<{
  work: Work;
  /** The ask this question is part of. */
  ask: string;
  decision: KoluChoice;
  field: ChoiceField;
}> = (props) => {
  /** THE ONE THING A PERSON MUST BE TOLD about a question they cannot answer
   *  yet: pressing Answer does not answer it, and it will still be there
   *  afterwards. Said ON the question — the form does not invite a blank it
   *  then reads back as an answer. */
  const StaysOpen: Component = () => (
    <p
      data-testid="conductor-ask-stays-open"
      data-field={props.decision.id}
      class={LINE_CLASS}
    >
      Nothing to pick yet — this one stays open when you answer the rest.
    </p>
  );

  /** THE HOST'S OWN WORDS when a list could not be read — drawn alone when
   *  there is nothing to pick, and above the chips when something can still
   *  be chosen. One paragraph either way. */
  const Failed: Component<{ readonly words: string }> = (said) => (
    <p
      data-testid="conductor-ask-failed"
      data-field={props.decision.id}
      class="mt-1.5 m-0 rounded-md border border-alert/55 bg-alert/[0.08] px-2 py-1 text-alert"
    >
      {said.words}
    </p>
  );

  /** WHAT CAN BE CHOSEN once a list — or a host that could not read one — is
   *  in hand: the chips, the search, the box and the rule for typed words. One
   *  face for `loaded` and for `failed`: a question that could not be asked is
   *  still answerable, so only the line above it differs. */
  const Choosable: Component<{
    readonly context: string;
    readonly options: ReadonlyArray<Choice>;
    readonly offered: ModelChoices;
    readonly empty: string;
    /** The host's own words, above what can still be chosen; absent when the
     *  list was read. */
    readonly failure?: string;
    /** A drafted model the last read no longer offered, if it was cleared. */
    readonly cleared?: string;
  }> = (shown) => {
    /** WHY THE MODEL TYPED IN THE BOX IS NOT ONE KOLU WOULD RECORD — the rule
     *  the answer is checked by where it is recorded, said as it is typed, so
     *  a refusal is never the first a person hears of it. None while the box
     *  is empty or holds a model id — and for a question with no box. */
    const typedWhy = (): Option.Option<string> => {
      const typed =
        typedDraftOf(props.ask, props.decision.id, props.field.standing())[0] ??
        "";
      if (typed === "") return Option.none();
      return Option.map(
        modelNotOffered(typed, "typed", shown.offered),
        (why) =>
          // The box is only ever drawn for a model question, so the list's own
          // context IS its harness.
          `${JSON.stringify(typed)} ${unofferedWhy(
            {
              key: props.decision.key,
              value: typed,
              why,
              harness: shown.context,
            },
            [],
            hostOf(props.work),
          )}.`,
      );
    };

    /** The options as they are drawn — the default first, the same default
     *  the draft is read through until somebody touches this question. */
    const chips = askChips(() => shown.options, props.field.standing);

    /** How answering with `value` is chosen — a pick, unless it is a model
     *  this person typed before, which goes back in the box as typed. */
    const chosenOf = (value: string): Chosen =>
      shown.options.find((one) => one.value === value)?.chosen ?? "picked";

    /** A chip pressed: a pick goes in as the pick; a model typed before goes
     *  back in the box, so it is sent as typed again.
     *
     *  A MODEL IS A MODEL OF ONE HARNESS. Naming a different harness here
     *  takes the model answered beside it with it, so that question is
     *  untouched again and opens on the new harness's own last model rather
     *  than carrying a model the new harness does not run. */
    const press = (value: string): void => {
      const moved = props.field.what() === "harness" && !isPressed(value);
      if (chosenOf(value) === "typed")
        typeOnly(props.ask, props.decision.id, value);
      else pickOnly(props.ask, props.decision.id, value);
      if (moved) forgetAskFields(props.ask, props.field.modelsBeside());
    };

    /** Whether a chip reads as the answer: the pick, or the words in the
     *  box. */
    const isPressed = (value: string): boolean =>
      value === shown.cleared
        ? false
        : chosenOf(value) === "typed"
          ? (typedDraftOf(
              props.ask,
              props.decision.id,
              props.field.standing(),
            )[0] ?? "") === value
          : draftOf(
              props.ask,
              props.decision.id,
              props.field.standing(),
            ).includes(value);

    return (
      <>
        {/* THE HOST COULD NOT LIST: its own words, ABOVE what can still be
            chosen — a person answering this does so knowing the list was not
            read. */}
        <Show when={shown.failure}>
          {(words) => <Failed words={words()} />}
        </Show>
        <Show when={shown.options.length > 0}>
          <AskOptions
            field={props.decision.id}
            options={chips()}
            usedBefore={props.field.usedValues()}
            picked={isPressed}
            onPick={press}
            searchLabel={
              props.field.what() === "model" ? "models" : "harnesses"
            }
          />
        </Show>
        <Show when={shown.options.length === 0 && shown.empty !== ""}>
          <p
            data-testid="conductor-ask-none"
            data-field={props.decision.id}
            class={LINE_CLASS}
          >
            {shown.empty}
          </p>
        </Show>
        <Show when={takesTyped(shown.offered)}>
          <input
            type="text"
            data-testid="conductor-ask-other"
            data-field={props.decision.id}
            placeholder="or name the model yourself"
            value={
              typedDraftOf(
                props.ask,
                props.decision.id,
                props.field.standing(),
              )[0] ?? ""
            }
            class={BOX_CLASS}
            onInput={(event) =>
              typeOnly(props.ask, props.decision.id, event.currentTarget.value)
            }
          />
          <Show when={Option.getOrUndefined(typedWhy())}>
            {(why) => (
              <p
                data-testid="conductor-ask-invalid"
                data-field={props.decision.id}
                class="mt-1.5 m-0 text-alert"
              >
                {why()}
              </p>
            )}
          </Show>
        </Show>
        <Show when={shown.cleared}>
          {(model) => (
            <p
              data-testid="conductor-ask-cleared"
              data-field={props.decision.id}
              class={LINE_CLASS}
            >
              {model()} is not in this list any more — pick another.
            </p>
          )}
        </Show>
        <button
          type="button"
          data-testid="conductor-ask-again"
          data-field={props.decision.id}
          class="mt-1.5 rounded-md border border-edge-bright px-2 py-1 text-fg-2 hover:text-fg cursor-pointer"
          onClick={() => props.field.askAgain()}
        >
          Ask again
        </button>
      </>
    );
  };

  /** NOTHING WAS ASKED — why, and that this one stays open. */
  const Unasked: Component<{
    readonly offer: Extract<Offer, { kind: "unasked" }>;
  }> = (shown) => (
    <>
      <p
        data-testid="conductor-ask-unasked"
        data-field={props.decision.id}
        class={LINE_CLASS}
      >
        {shown.offer.words}
      </p>
      <StaysOpen />
    </>
  );

  /** THE WAIT AS IT IS DRAWN — the Conductor's busy mark, the words and how
   *  long so far, counted from the ask's own stamp on the app's clock. The
   *  words are the live region; the seconds are a `timer` beside them, so a
   *  tick is not a status announcement. Shared by the ask that has no list yet
   *  and by a remembered list being checked. */
  const Busy: Component<{
    readonly testid: string;
    readonly words: string;
    readonly since: string;
  }> = (shown) => {
    const now = useShownClock();
    return (
      <p
        data-testid={shown.testid}
        data-field={props.decision.id}
        class={`${LINE_CLASS} flex items-baseline gap-2`}
      >
        <span
          data-testid={`${shown.testid}-dot`}
          aria-hidden="true"
          class={`mt-1 inline-block h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT.busy}`}
        />
        <span role="status">{shown.words}</span>
        <span role="timer" data-testid={`${shown.testid}-elapsed`}>
          · {elapsedSince(shown.since, now())}
        </span>
      </p>
    );
  };

  /** THE ASK IS ON ITS WAY, with no list to show yet. */
  const Loading: Component<{
    readonly offer: Extract<Offer, { kind: "loading" }>;
  }> = (shown) => (
    <>
      <Busy
        testid="conductor-ask-loading"
        words={shown.offer.words}
        since={shown.offer.since}
      />
      <StaysOpen />
    </>
  );

  /** THE LIST — the options, and the box for a harness that cannot list. */
  const Loaded: Component<{
    readonly offer: Extract<Offer, { kind: "loaded" }>;
  }> = (shown) => (
    <>
      <Show
        when={shown.offer.fresh.kind === "checking" ? shown.offer.fresh : null}
      >
        {(fresh) => (
          <Busy
            testid="conductor-ask-checking"
            words="Checking this list is still current…"
            since={fresh().since}
          />
        )}
      </Show>
      <Choosable
        context={shown.offer.context}
        options={shown.offer.options}
        offered={shown.offer.offered}
        empty={shown.offer.empty}
        cleared={props.field.cleared()}
      />
    </>
  );

  /** THE HOST COULD NOT LIST — its own words, above what can still be chosen,
   *  and still answerable. The offer is `unavailable` because that is what the
   *  arm says: the words are held once, on the arm. */
  const FailedOffer: Component<{
    readonly offer: Extract<Offer, { kind: "failed" }>;
  }> = (shown) => (
    <Choosable
      context={shown.offer.context}
      options={shown.offer.options}
      offered={{ kind: "unavailable", why: shown.offer.why }}
      empty={shown.offer.empty}
      failure={shown.offer.why}
      cleared={props.field.cleared()}
    />
  );

  /** ONE KIND'S FACE: the arm it draws and the drawing itself. */
  type Face<K extends Offer["kind"]> = {
    readonly arm: (offer: Offer) => Extract<Offer, { kind: K }> | null;
    readonly draw: Component<{ readonly offer: Extract<Offer, { kind: K }> }>;
  };

  /** EVERY KIND'S FACE, IN ONE TABLE — a kind added to `Offer` fails the type
   *  check until it has an entry here. */
  const FACES = {
    unasked: {
      arm: (one: Offer) => (one.kind === "unasked" ? one : null),
      draw: Unasked,
    },
    loading: {
      arm: (one: Offer) => (one.kind === "loading" ? one : null),
      draw: Loading,
    },
    loaded: {
      arm: (one: Offer) => (one.kind === "loaded" ? one : null),
      draw: Loaded,
    },
    failed: {
      arm: (one: Offer) => (one.kind === "failed" ? one : null),
      draw: FailedOffer,
    },
  } satisfies { readonly [K in Offer["kind"]]: Face<K> };

  /** DRAW THE OFFER — every face in {@link FACES}, matched by its own arm
   *  guard. This is the ONLY list of drawings: a face that is written is
   *  always mounted, and a kind without one does not compile. `<Match>` keeps
   *  one subtree per kind, so a tick or a re-read updates the face rather than
   *  rebuilding it. The table pairs each arm with its drawing; a union cannot
   *  carry that pairing through `Object.values`, so it is widened once here,
   *  where the table's own type guarantees the pairing. The matches are made
   *  once, in the component's setup: one static `<Match>` per kind, never a
   *  list that re-renders. */
  const Drawn: Component<{ readonly offer: Offer }> = (shown) => {
    const matches = Object.values(FACES).map((face) => (
      <Match when={face.arm(shown.offer)}>
        {(one) => {
          const Draw = face.draw as Component<{ readonly offer: Offer }>;
          return <Draw offer={one()} />;
        }}
      </Match>
    ));
    return <Switch>{matches}</Switch>;
  };

  return <Drawn offer={props.field.offer()} />;
};

export default WorkChoiceQuestion;
export { WorkChoiceQuestion };
