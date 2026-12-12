/**
 * THE PIECES OF WORK KOLU HOLDS — the map, every rule for moving one, and what
 * a reader is told about them.
 *
 * ## A work is its key, and the map is keyed by it
 *
 * `works` is a map from {@link WorkId} (the string encoding of a
 * {@link WorkKey}) to the record. So a second card for one branch is not
 * something a caller can create: {@link WorkStore.openFor} of a key that
 * exists answers THAT work, reopening it if it had ended. That is the whole
 * of the defect this round was opened for — three cards, one branch — and it
 * is closed by the shape rather than by a check.
 *
 * ## Members are a map of their own, and ending takes them with it
 *
 * Membership lives in `./memberStore.ts`, keyed by terminal, so a terminal is
 * in at most one work. A work that ENDS drops its members in the same step,
 * in this one writer — which is why a finished card has nowhere to draw a
 * terminal, a lock or an open question.
 *
 * ## Losing terminals never ends a work
 *
 * A work whose members have all gone is an OPEN work with no terminals: the
 * card says so, and the Conductor is woken ONCE with exactly that
 * ({@link WorkStoreDeps.noTerminals}). The only endings are the forge's two
 * and a Stop.
 *
 * ## Insertion order IS the contract
 *
 * A work sits where it was opened, so a card keeps its place for as long as
 * it is in progress.
 */
import { type PrResult, PrResultSchema } from "@kolu/terminal-vocab/schema";
import { Option, Schema } from "effect";
import { notKeptWhy } from "kolu-common/workFiles";
import { type MemberReading, MemberReadingSchema } from "kolu-common/works";
import type { WorkCodeView } from "kolu-common/works";
import {
  capFinished,
  type Driver,
  driverOf,
  endWork,
  filesSeen,
  finished,
  handBack as handBackRecord,
  heldPr,
  inProgress,
  joinWork,
  keepFailed,
  keepFiles,
  leaveWork,
  openAsks,
  openWork,
  parseStore,
  hostOf,
  linkedFolderOf,
  mergedHeadOf,
  notKeptOf,
  recordWorktree,
  reopenWork,
  type RequestWords,
  takeOver as takeOverRecord,
  type Work,
  type WorkId,
  type ParsedWorkKey,
  type Rekey,
  rekeyed,
  rootOf,
  runningOn,
  tidyMayRun,
  type WorkMember,
  type WorkRole,
  WorkRefusal,
  type WorkStoreValue,
  workIdOf,
  watchedRef,
  verdictWaiting,
  worktreeKept,
  worktreeRemoved,
  type WorktreeKeptWhy,
} from "kolu-work";
import type { Logger } from "pino";
import { dropOpenAsks, type SettledAsk } from "./askNews.ts";
import type { WatchJoin } from "./members.ts";
import {
  joined as joinedMember,
  type Member,
  type MemberStore,
  memberView,
  restoredAll,
} from "./memberStore.ts";
import type { BranchWatch, WatchedPr } from "./observation.ts";
import type {
  PersistedMembers,
  PersistedWorkCodeViews,
  PersistedWorks,
} from "./persisted.ts";
import type { RecordWrites } from "./recordWrites.ts";
import type { RetireAnswer, WorktreeRetire } from "./retire.ts";
import type { WorkCodeViewStore } from "./workCodeViewStore.ts";
import { type WorkFiles, workDirOf } from "./workFiles.ts";

/** HOW MANY FINISHED WORKS KOLU KEEPS — with their files.
 *
 *  The host's number, not the model's: it is a budget on the state root this
 *  process writes under (every kept work holds a directory of copied files
 *  beside the record), and a retention rule living inside a package about what
 *  a work IS would be a storage decision no reader could find. */
export const FINISHED_KEPT = 20;

/** One member, as a reader outside this package is told about it. */
export interface MemberDetail {
  readonly ref: string;
  readonly work: WorkId;
  readonly role: WorkRole;
  readonly name: string;
  readonly agent: string | null;
  readonly joined: WatchJoin;
}

/** The work a terminal is a member of, and that member. */
export interface MemberAt {
  readonly id: WorkId;
  readonly work: Work;
  readonly member: Member;
}

/** What opening a key answered: the work, and whether this call is what
 *  created it. A caller asking for a key that already exists is told so, and
 *  asks only the setup questions that have no answer. */
export interface Opened {
  readonly id: WorkId;
  readonly work: Work;
  readonly created: boolean;
  /** Whether this call brought an ended work back. */
  readonly reopened: boolean;
}

/** What a re-key came to — `kolu-work`'s {@link Rekey}, or one of two things
 *  by meaning: NOTHING to re-key (the work is gone, or git has named its key
 *  already), or PUT OFF to the next answer (its files are being kept, or its
 *  folder could not be moved) with the work still under its old key. */
export type RekeyDone =
  | Rekey
  | { readonly kind: "nothing" }
  | { readonly kind: "deferred" };

/** WHETHER A RE-KEY PLACED THE WORK — every answer but a put-off one leaves
 *  nothing under a key git has not named. What `work_open` is told before it
 *  opens: an open earlier work that was not placed refuses the open. */
export const placement = (done: RekeyDone): "placed" | "put-off" =>
  done.kind === "deferred" ? "put-off" : "placed";

/** WHERE THE WORK RE-KEYED AT `id` IS NOW — its new id when it moved, `id`
 *  when it stayed, none when the re-key ended it. */
export const rekeyedTo = (
  done: RekeyDone,
  id: WorkId,
): Option.Option<WorkId> => {
  switch (done.kind) {
    case "moved":
      return Option.some(done.to);
    case "nothing":
    case "deferred":
      return Option.some(id);
    case "stamped":
    case "held":
      return done.ended ? Option.none() : Option.some(id);
    default:
      return done satisfies never;
  }
};

export interface WorkStore {
  /** THE MEMBERS, as the other half of the store's one value: read here,
   *  and every write parsed with the works before it is assigned. */
  readonly members: MemberStore;
  /** The boot read: the remembered works, the members that go with them, and
   *  where each work's Code view stood. Only the newest
   *  {@link FINISHED_KEPT} finished works are kept — the rest are dropped,
   *  with their kept files and Code views, before anything is published, and
   *  the smaller record is written once. */
  readonly load: (
    kept: PersistedWorks,
    members: PersistedMembers,
    views: PersistedWorkCodeViews,
  ) => void;
  /** Every work with its id, in the order they were opened. */
  readonly all: () => ReadonlyArray<readonly [WorkId, Work]>;
  /** The works a READER is given: in progress oldest first, then the finished
   *  ones newest first. */
  readonly read: () => ReadonlyArray<readonly [WorkId, Work]>;
  /** EVERY QUESTION STILL WAITING ON A PERSON, across the works in progress —
   *  ask ids, oldest work first. Derived from the decisions like every other
   *  reading of "what is open", so no second list can disagree with the
   *  cards. Published as the frame's `workAsks`, which a browser hears before
   *  the works' own records arrive. */
  readonly openAsks: () => ReadonlyArray<string>;
  /** The work by that id — none for an id kolu holds no work for, which is
   *  what an agent naming a work it never opened hands in. */
  readonly get: (id: WorkId) => Option.Option<Work>;
  readonly at: (ref: string) => MemberAt | undefined;
  /** A work that exists and has not ended, or the refusal that says which of
   *  the two it failed. */
  readonly openAt: (id: WorkId) => Work;
  /** OPEN THE WORK FOR THIS KEY — idempotent. The work {@link forKey}
   *  answers comes back as it stands (reopened if it had ended); a key with
   *  none holds a new one. Only a PARSED key reaches here: a branch whose
   *  repository git named, or a watch of a terminal its host holds. */
  readonly openFor: (opened: {
    readonly key: ParsedWorkKey;
    readonly title: string;
    readonly request: RequestWords;
  }) => Opened;
  /** THE WORK `work_open` OF THIS KEY ANSWERS, if any: an OPEN work on the
   *  same host, repository root and branch under another id (one kept under
   *  its old key, `held`), else the work at the key's own id. */
  readonly forKey: (
    key: ParsedWorkKey,
  ) => Option.Option<readonly [WorkId, Work]>;
  /** RE-KEY A BRANCH WORK TO THE ROOT GIT NAMED — `kolu-work`'s `rekeyed`,
   *  written in the kept-files queue at the moment it runs: a move carries
   *  the work's kept files FIRST, then its record, members, Code view and
   *  live PR to the new id; a work ended because its branch already runs as
   *  another open work ends the ordinary way (questions dropped, files kept)
   *  with no cap — so the list holds ONE MORE finished work than the cap
   *  until the next ordinary ending, start or restore caps it. Nothing is
   *  ever removed. A `held` work whose root is unchanged is not rewritten.
   *  `nothing` is a re-key with nothing to do; `deferred` one left for the
   *  next answer. */
  readonly rekey: (id: WorkId, root: string) => Promise<RekeyDone>;
  /** The stored branch works on `host` and `branch` whose repository git has
   *  not named yet — `as-written` or `held` — ended ones included, each
   *  saying whether it is open: the works a `work_open` re-keys before it
   *  opens anything. */
  readonly unrooted: (
    host: string,
    branch: string,
  ) => ReadonlyArray<{
    readonly id: WorkId;
    readonly repo: string;
    readonly open: boolean;
  }>;
  /** Write a work back. */
  readonly save: (id: WorkId, work: Work) => void;
  /** STOP a work — the one ending nobody observed. */
  readonly stop: (id: WorkId, by: "you" | "conductor") => Work;
  /** ... and bring one back — refused (`branch-open`) while another work is
   *  open on the same host, repository root and branch. */
  readonly reopen: (id: WorkId) => Work;
  /** A member leaves. The work stays as it is — losing terminals is not an
   *  ending — and the Conductor is woken once when the last one goes. */
  readonly leave: (ref: string, why: "closed" | "released" | "gone") => void;
  /** A terminal joins a work in a role, leaving whatever else it was doing.
   *  Refuses a role this work already has (one planner, one implementor). */
  readonly join: (
    id: WorkId,
    ref: string,
    role: WorkRole,
    joined: WatchJoin,
  ) => void;
  /** THE WORK NOTHING HAS HAPPENED IN, DECLINED — removed rather than ended.
   *  Answers whether it went. */
  readonly declined: (id: WorkId) => boolean;
  /** A MEMBER TERMINAL THE CONDUCTOR DRIVES, and who is driving it — or the
   *  refusal that says it is none. */
  readonly driven: (ref: string) => MemberAt & { readonly driver: Driver };
  /** The keys changed hands: the act, on the work's timeline. */
  readonly handover: (ref: string, what: "taken-over" | "handed-back") => void;
  /** EVERY WORK, REPLACED — a restored backup, with its members and its
   *  works' Code views. Only the newest {@link FINISHED_KEPT} finished works
   *  are kept: the rest are dropped, with their kept files and Code views,
   *  before anything is published. Answers the refs that are no longer
   *  members of anything. */
  readonly restore: (
    kept: PersistedWorks,
    members: PersistedMembers,
    views: PersistedWorkCodeViews,
  ) => ReadonlyArray<string>;
  /** THE WATCHER'S SCOPE — every member terminal of a work in progress. */
  readonly memberRefs: () => ReadonlyArray<string>;
  /** ... and the same members with what kolu knows about each. */
  readonly membersDetail: () => ReadonlyArray<MemberDetail>;
  /** The works moved: every reader told, and the file owed a write. */
  readonly changed: () => void;
  /** Just the readers — for the edges that write the file themselves. */
  readonly publishWorks: () => void;
  /** ... and the same for how the member terminals stand, on its own clock. */
  readonly publishReadings: () => void;
  /** WHAT THE WORK'S OWN PR WATCH READ, kept live and published — the
   *  `workPrs` collection. Held only while the work is an open branch work;
   *  anything else is dropped by the same pass that publishes the works. */
  readonly prRead: (id: WorkId, reading: PrResult) => void;
  /** What the `works` key holds. */
  readonly persisted: () => PersistedWorks;
  /** PUT A WORK'S CODE VIEW WHERE A PERSON LEFT IT — refused for a work kolu
   *  does not hold, so no view is made without its work, as none outlives
   *  one. An equal write is dropped by the view store. */
  readonly setCodeView: (id: WorkId, view: WorkCodeView) => void;
  /** THE PULL-REQUEST WATCH'S SCOPE — every work IN PROGRESS that is a branch
   *  on a machine. Read off the works' own keys, so there is no second list
   *  that can disagree with the cards. */
  readonly branchWatches: () => ReadonlyArray<BranchWatch>;
  /** A TERMINAL ON THIS HOST CLOSED — re-ask every work a tidy may run on
   *  ({@link tidyMayRun}) whose latest verdict is a WAITING one
   *  ({@link verdictWaiting}), or whose attempt is running right now. One of
   *  the two moments a tidy is triggered; the other is the end of an ending,
   *  which asks unconditionally. */
  readonly tidyHost: (host: string) => void;
}

/** The sentence behind a thrown thing — the harness's refusals and the wire
 *  errors carry a WHOLE SENTENCE in `why`, and that is the half a reader is
 *  shown. */
const sentenceOf = (err: unknown): string => {
  if (typeof err === "object" && err !== null && "why" in err) {
    const { why } = err;
    if (typeof why === "string" && why !== "") return why;
  }
  return err instanceof Error ? err.message : String(err);
};

/**
 * WHAT MOVED, PUBLISHED — one helper, parameterised by what "moved" means for
 * the thing in it.
 */
const publishMoved = <K, T>(
  published: Map<K, T>,
  now: ReadonlyMap<K, T>,
  same: (a: T, b: T) => boolean,
  out: (key: K, value: T | null) => void,
): void => {
  for (const [key, value] of now) {
    const was = published.get(key);
    if (was !== undefined && same(was, value)) continue;
    published.set(key, value);
    out(key, value);
  }
  for (const key of [...published.keys()]) {
    if (now.has(key)) continue;
    published.delete(key);
    out(key, null);
  }
};

export interface WorkStoreDeps {
  readonly workFiles: WorkFiles;
  /** A MERGED WORK'S WORKTREE, retired on the machine it lives on. */
  readonly retire: WorktreeRetire;
  readonly publishWork: (id: WorkId, work: Work | null) => void;
  readonly publishMember: (terminal: string, member: WorkMember | null) => void;
  readonly publishReading: (
    terminal: string,
    reading: MemberReading | null,
  ) => void;
  /** ... and ONE WORK'S LIVE PULL REQUEST — `null` once its work ended or
   *  went. */
  readonly publishPr: (id: WorkId, pr: PrResult | null) => void;
  /** A WORK, A MEMBER ROW OR A READING MOVED — every reader of the `works`
   *  resource is owed a redraw. */
  readonly worksMoved: () => void;
  /** THE WATCH'S SCOPE MAY HAVE MOVED — a member joined or left, or a branch
   *  gained or lost work in flight. Two lists, one sink, because the watcher
   *  re-chooses both from one read; it compares the scope itself, so saying
   *  this when nothing moved costs one comparison. */
  readonly watchScopeMoved: () => void;
  /** THIS CHANGE ENDED THE WORK, and these are the questions that went with
   *  it — recorded as dropped by this writer in the same step as the ending,
   *  because nobody can answer a question about a work that is over. Each one
   *  arrives settled: what its transcript row now says, and what the
   *  Conductor is woken with. A work with no open question does not call it.
   */
  readonly ended: (settled: ReadonlyArray<SettledAsk>) => void;
  /** THE LAST TERMINAL WENT. Called ONCE per emptying, with the work that is
   *  still open and now has nobody doing it — which is the whole of what the
   *  Conductor is told (never "gone, so I ended it"). */
  readonly noTerminals: (id: WorkId, work: Work) => void;
  readonly records: RecordWrites<"works" | "members">;
  /** Where each work's Code view stands — kept exactly as long as its work,
   *  by the store's one rule for a work going (`forgetGone`). */
  readonly views: WorkCodeViewStore;
  readonly log: Logger;
}

export const workStore = (deps: WorkStoreDeps): WorkStore => {
  /** THE WORKS AND THEIR MEMBERS, AS ONE VALUE — replaced whole, and only by
   *  {@link commit}, which parses it first. A next value that breaks one of
   *  the store's rules (`kolu-work`'s `parseStore`) is a thrown defect and is
   *  never assigned: a transition that forgets an ordering is found at the
   *  write that made it, not at the next boot's recovery screen. */
  let value: WorkStoreValue<Member> = parseStore(new Map(), new Map());
  const commit = (
    works: ReadonlyMap<WorkId, Work>,
    members: ReadonlyMap<string, Member>,
  ): void => {
    value = parseStore(works, members);
  };
  /** One work written back, the members as they stand. */
  const setWork = (id: WorkId, work: Work): void => {
    const next = new Map(value.works);
    next.set(id, work);
    commit(next, value.members);
  };
  /** The works as they are, minus `gone`, and every member of each with
   *  them — in the one commit, so no member outlives its work. */
  const dropWorks = (gone: ReadonlyArray<WorkId>): void => {
    if (gone.length === 0) return;
    const dropped = new Set(gone);
    commit(
      new Map([...value.works].filter(([id]) => !dropped.has(id))),
      new Map([...value.members].filter(([, one]) => !dropped.has(one.work))),
    );
  };
  /** The members' face onto the same value. */
  const members = memberView(
    () => value.members,
    (next) => commit(value.works, next),
  );
  const publishedWorks = new Map<WorkId, Work>();
  const publishedMembers = new Map<string, WorkMember>();
  const publishedReadings = new Map<string, MemberReading>();
  const sameReading = Schema.toEquivalence(MemberReadingSchema);
  /** EACH OPEN BRANCH WORK'S PR, as its watch last read it — the forge's
   *  answer for the work's own key, never a member's. */
  const livePrs = new Map<WorkId, PrResult>();
  const publishedPrs = new Map<WorkId, PrResult>();
  const samePr = Schema.toEquivalence(PrResultSchema);
  const nowIso = (): string => new Date().toISOString();

  const everyWork = (): ReadonlyArray<readonly [WorkId, Work]> => [
    ...value.works,
  ];

  /** THE LIVE PRs, PUBLISHED — after dropping every one whose work is out of
   *  the watch's scope ({@link branchWatches}, the one statement of it), so
   *  an ended work's mark goes with it. */
  const publishPrs = (): void => {
    const watched = new Set(branchWatches().map((one) => one.work));
    for (const id of [...livePrs.keys()])
      if (!watched.has(id)) livePrs.delete(id);
    publishMoved(publishedPrs, livePrs, samePr, deps.publishPr);
  };

  const publishWorks = (): void => {
    publishMoved(
      publishedWorks,
      value.works,
      (was, now) => was === now,
      deps.publishWork,
    );
    publishMoved(
      publishedMembers,
      new Map(
        [...members.all()].map(([ref, one]) => [
          ref,
          { work: one.work, role: one.role, joinedAt: one.joinedAt },
        ]),
      ),
      (was, now) =>
        was.work === now.work &&
        was.role === now.role &&
        was.joinedAt === now.joinedAt,
      deps.publishMember,
    );
    publishPrs();
  };
  const publishReadings = (): void => {
    publishMoved(
      publishedReadings,
      members.readings(),
      sameReading,
      deps.publishReading,
    );
  };
  const changed = (): void => {
    publishWorks();
    deps.records.schedule("works");
  };

  /** NO VIEW WITHOUT ITS WORK — the half of the rule that lets a view go.
   *  Every place the works are replaced or lose one asks it. */
  const viewsKeepTheirWorks = (): void =>
    deps.views.keepOnly(new Set(value.works.keys()));

  /** THE KEPT-FILES DIRECTORY OPERATIONS, ONE AT A TIME — a sweep, and a
   *  re-key (which moves a work's folder before its record). A sweep reads
   *  the works when it RUNS, not when it was asked for, so a re-key queued
   *  before it has already renamed the folder and moved the record the sweep
   *  then reads; and a re-key never lands in the middle of a sweep that read
   *  the directory before the rename. */
  let fileOps: Promise<unknown> = Promise.resolve();
  const serial = <T>(op: () => T | Promise<T>): Promise<T> => {
    const run = fileOps.then(op);
    fileOps = run.catch(() => undefined);
    return run;
  };
  const onFiles = (op: () => Promise<void>, failed: string): void => {
    serial(op).catch((err: unknown) => {
      deps.log.warn({ err }, failed);
    });
  };

  /** THE RULE FOR EVERY WAY A WORK GOES — the finished cap, a declined card,
   *  a restored backup that lacks it, and a copy that lands after its work was
   *  evicted: what it left behind goes too. Its kept files are swept, and its
   *  Code view is forgotten, so neither outlives the work. Said here once;
   *  every place a work goes asks it. */
  const forgetGone = (): void => {
    viewsKeepTheirWorks();
    onFiles(
      () => deps.workFiles.sweep([...value.works.keys()].map(workDirOf)),
      "kolu-server: the conductor could not delete the files of works it no longer keeps",
    );
  };

  /** THE FINISHED CAP, SAID ONCE — drop every finished work past the newest
   *  {@link FINISHED_KEPT}, and let what they left behind go with them
   *  ({@link forgetGone}). Answers whether it dropped anything, so a caller
   *  adds only its own publish and save.
   *
   *  It waits on no host and no copy: it is a count over the records, which is
   *  what keeps the cap running when a listing never answers. */
  const capHistory = (): boolean => {
    const { dropped } = capFinished(everyWork(), FINISHED_KEPT);
    if (dropped.length === 0) return false;
    dropWorks(dropped.map(([id]) => id));
    forgetGone();
    return true;
  };

  /** The ended works whose files are being kept RIGHT NOW. A re-key leaves
   *  them be until the keep is written — the keep writes under the id the
   *  work ended with — and asks again at the next answer. */
  const closing = new Set<WorkId>();

  /** WHERE A WORK'S FILES ARE — the folder git last named for the work's own
   *  key, on the key's host, which outlives its terminals. */
  const worktreeOf = (
    work: Work,
  ): Option.Option<{ host: string; worktree: string }> =>
    work.worktree.kind === "at"
      ? Option.some({ host: hostOf(work), worktree: work.worktree.path })
      : Option.none();

  /** THE TWO WAYS THE COPY AT AN ENDING COMES OUT: it RAN — whatever came of
   *  it is on the record, and whether that is enough to retire the folder is
   *  the record's answer, read afterwards — or it never ran at all because the
   *  work moved on. The second is its own value because it is the one that
   *  must STOP a caller: a copy that copied nothing has settled nothing, and
   *  the folder is not this call's to touch. */
  type KeepOutcome =
    | {
        /** THE COPY RAN, and its result is on the record: a success as the
         *  kept files (or, when some were too big or the folder held more, as
         *  `keep-failed` with the reason), and a failure as `keep-failed`.
         *  `unreachable` is the host's words when its listing could not be
         *  read at all — the keep then holds only the files kolu saw appear. */
        readonly kind: "ran";
        readonly unreachable: string | null;
      }
    | {
        /** THE WORK MOVED ON while the listing was pending — a reopen, a
         *  restore, or a newer ending — so nothing was copied and nothing was
         *  written back. A newer ending has a close-out of its own that settles
         *  the folder; a reopen or a restore starts none, and the folder stays
         *  as it is. This call touches neither. */
        readonly kind: "moved-on";
      };

  /** ... and a copy that ran, which is what a tidy takes. */
  type Ran = Extract<KeepOutcome, { kind: "ran" }>;

  /** THE COPY HALF OF AN ENDING — list `.waterfall/` in the work's folder and
   *  copy it into kolu, sharing one function between the ending and a tidy so
   *  a folder's files are saved the same way whenever they are saved. The
   *  copy's own outcome is caught and written as `keep-failed`; the WRITE of
   *  it is not — a store fault there is a defect, never a sentence on the
   *  timeline.
   *
   *  {@link KeepOutcome} is the whole of what it answers, and the `moved-on`
   *  arm is the one a caller must act on: the files of the ending this call
   *  started with are nobody's to save any more, and tidying the folder now
   *  would remove files the newest ending has not copied yet. */
  const keepEnding = async (
    id: WorkId,
    at: { host: string; worktree: string },
  ): Promise<KeepOutcome> => {
    closing.add(id);
    const ending = value.works.get(id);
    if (ending === undefined || ending.state.kind !== "ended") {
      closing.delete(id);
      return { kind: "moved-on" };
    }
    const paths = new Set(filesSeen(ending));
    let more = false;
    let unreachable: string | null = null;
    try {
      const listed = await deps.workFiles.list(at);
      for (const path of listed.paths) paths.add(path);
      more = listed.more;
    } catch (err) {
      unreachable = sentenceOf(err);
      deps.log.warn(
        { err, work: id },
        "kolu-server: the conductor could not list a finished work's files",
      );
    }
    /** THE ENDING THAT STARTED THIS COPY, if it is still the one on the work.
     *  Compared by the `state` object itself, which every ending (and
     *  `keepFiles`) makes anew — sound only while ONE COPY runs per ending,
     *  which is what the ending's own close-out does: a second ending starts
     *  its own copy, and this one then answers `moved-on` rather than writing
     *  over it. */
    const sameEnding = (): Work | undefined => {
      const current = value.works.get(id);
      return current?.state === ending.state ? current : undefined;
    };
    try {
      // THE WORK MOVED ON while the listing was pending: nothing of THIS
      // ending's is left to save, and no directory was made by a copy that
      // never started.
      if (sameEnding() === undefined) return { kind: "moved-on" };
      if (paths.size > 0) {
        const result = await deps.workFiles
          .keep({ ...at, work: workDirOf(id), paths: [...paths] })
          .then(
            (done) => ({ kind: "copied", done }) as const,
            (err: unknown) => ({ kind: "failed", err }) as const,
          );
        const current = sameEnding();
        if (current !== undefined) {
          if (result.kind === "failed") {
            setWork(id, keepFailed(current, sentenceOf(result.err), nowIso()));
          } else {
            const { done } = result;
            const copied = keepFiles(current, {
              files: done.kept,
              at: nowIso(),
            });
            const kept = Option.match(
              notKeptWhy({ tooBig: done.tooBig, more }),
              {
                onNone: () => copied,
                onSome: (why) => keepFailed(copied, why, nowIso()),
              },
            );
            setWork(id, kept);
          }
        } else {
          // THE WORK MOVED ON WHILE THE COPY RAN — a reopen, a restore, or a
          // newer ending. Its answer is not this ending's to write, and the
          // folder it was saved from is not this call's to retire.
          if (!value.works.has(id)) {
            // A copy that started before eviction can still create a
            // directory.
            forgetGone();
          }
          return { kind: "moved-on" };
        }
      }
    } finally {
      closing.delete(id);
    }
    return { kind: "ran", unreachable };
  };

  /** THE WORKS WHOSE FOLDER IS BEING RETIRED RIGHT NOW — one tidy per work at
   *  a time, so the end of an ending and a terminal closing in the same
   *  instant ask once. */
  const tidying = new Set<WorkId>();
  /** ... and the works a trigger reached WHILE one was running. The second
   *  trigger exists for a terminal closing during an attempt, and dropping it
   *  is how a folder waits for ever: it earns ONE more attempt after. */
  const again = new Set<WorkId>();

  /** Record a kept verdict — and nothing at all when it is the one already on
   *  the timeline. */
  const recordKept = (id: WorkId, why: WorktreeKeptWhy, work: Work): void => {
    const next = worktreeKept(work, why, nowIso());
    if (next === work) return;
    setWork(id, next);
    changed();
  };

  /** RETIRE A MERGED WORK'S WORKTREE — the careful removal, in the one order
   *  that can lose nothing, and one at a time per work.
   *
   *  `ending` is the outcome of the ending's own copy — {@link Ran}, never a
   *  `moved-on` one (that close-out stops before it gets here): it FEEDS this
   *  attempt, so a merged ending lists and copies `.waterfall/` once, and only
   *  a later attempt copies again.
   *
   *  The work is re-read after every await: a reopen, a restore or another
   *  ending's write while this runs makes the tidy moot, and the check is
   *  {@link tidyMayRun} each time rather than a snapshot of it. */
  const tidy = async (id: WorkId, ending?: Ran): Promise<void> => {
    if (tidying.has(id)) {
      again.add(id);
      return;
    }
    const due = value.works.get(id);
    const first = due === undefined ? Option.none() : linkedFolderOf(due);
    if (due === undefined || !tidyMayRun(due) || Option.isNone(first)) return;
    tidying.add(id);
    try {
      // THE FILES FIRST: they are about to become unrecoverable, and a copy
      // that did not complete keeps the folder rather than losing them. An
      // ending that just copied them hands that copy on.
      const copied =
        ending ??
        (await keepEnding(id, {
          host: hostOf(due),
          worktree: first.value.folder,
        }));
      // A COPY THAT TOOK NOTHING because the work moved on has settled
      // nothing: a newer ending's close-out saves the files and asks again,
      // and a reopen or a restore leaves the folder alone.
      if (copied.kind === "moved-on") return;
      const unreachable = copied.unreachable;
      const kept = value.works.get(id);
      if (kept === undefined || !tidyMayRun(kept) || kept.key.kind !== "branch")
        return;
      if (unreachable !== null) {
        recordKept(id, { kind: "host", words: unreachable }, kept);
        return;
      }
      if (Option.isSome(notKeptOf(kept))) {
        recordKept(id, { kind: "files-not-kept" }, kept);
        return;
      }
      let answer: RetireAnswer;
      try {
        answer = await deps.retire.retire({
          host: hostOf(kept),
          repo: first.value.root,
          branch: kept.key.branch,
          pushed: mergedHeadOf(kept),
          // THE FOLDER KOLU SAVED FROM: this attempt's copy, or the ending's.
          // A guard on the machine, never the target.
          savedFrom: first.value.folder,
        });
      } catch (err) {
        recordKept(id, { kind: "host", words: sentenceOf(err) }, kept);
        return;
      }
      const now = value.works.get(id);
      if (now === undefined || !tidyMayRun(now)) return;
      switch (answer.kind) {
        case "removed": {
          setWork(id, worktreeRemoved(now, answer.branch, nowIso()));
          changed();
          return;
        }
        case "kept":
          recordKept(id, answer.why, now);
          return;
        case "absent": {
          const absent = recordWorktree(now, { kind: "absent" });
          if (absent !== now) {
            setWork(id, absent);
            changed();
          }
          return;
        }
        default:
          return answer satisfies never;
      }
    } finally {
      tidying.delete(id);
      // A TRIGGER THAT ARRIVED DURING THIS ATTEMPT RUNS ONCE MORE. Fresh, so
      // the second attempt copies the files again; a reopen or a new ending
      // makes `tidyMayRun` false and it stops there.
      if (again.delete(id)) void tidy(id);
    }
  };

  /** Keep the ending's files before tidying a merged worktree. Retention has
   *  already been applied by the ending, independent of either file operation.
   *
   *  A COPY THAT COPIED NOTHING STOPS HERE: the work moved on. A newer ending
   *  has a close-out of its own that settles the folder; a reopen or a restore
   *  starts none, and the folder stays as it was. Either way, tidying now with
   *  THIS ending's answer would ask the machine to remove a folder whose files
   *  the newer record has never copied. */
  const closeOut = async (
    id: WorkId,
    at: Option.Option<{ host: string; worktree: string }>,
  ): Promise<void> => {
    const ending = value.works.get(id);
    if (ending === undefined || ending.state.kind !== "ended") return;

    const copied: KeepOutcome = Option.isSome(at)
      ? await keepEnding(id, at.value)
      : { kind: "ran", unreachable: null };
    if (copied.kind === "moved-on") return;
    changed();
    deps.records.now("works");
    void tidy(id, copied);
  };

  /** WRITE A WORK BACK — and close it out when this is the change that ended
   *  it. The members go WITH the ending, in this one commit: that is what
   *  makes "a finished work has no terminals" true rather than checked. */
  const save = (id: WorkId, work: Work): void => {
    const before = value.works.get(id);
    if (before?.state.kind !== "open" || work.state.kind !== "ended") {
      setWork(id, work);
      return;
    }
    end(id, work, true);
  };

  /** THE ENDING ITSELF — `save`'s, and a re-key's with `cap: false`. */
  const end = (id: WorkId, work: Work, cap: boolean): void => {
    const at = worktreeOf(work);
    // THE QUESTIONS GO WITH IT — the one edge where a question stops being
    // answerable, because the work it is about is over. Recorded HERE rather
    // than handed back to the module that asks: the ending, the dropping and
    // the members leaving are one write by the one writer, so nothing
    // re-enters this function while the work is half-ended.
    const asks = dropOpenAsks(id, work, nowIso());
    const nextWorks = new Map(value.works);
    nextWorks.set(id, asks.work);
    const nextMembers = new Map(
      [...value.members].filter(([, one]) => one.work !== id),
    );
    const dropped = value.members.size - nextMembers.size;
    commit(nextWorks, nextMembers);
    if (asks.settled.length > 0) {
      changed();
      deps.ended(asks.settled);
    }
    // THE WATCH'S SCOPE MOVED — this work is no longer in progress, so its
    // branch's pull request is no longer watched, and any terminals it had
    // left with the ending. Said whether or not there were any to lose:
    // a work whose PR was merged after its terminals were already closed is
    // the case this round exists for, and the scope moved all the same.
    if (dropped > 0) deps.records.schedule("members");
    // A re-key ends a duplicate without removing any finished work.
    if (cap) {
      capHistory();
      changed();
      deps.records.now("works");
    }
    deps.worksMoved();
    deps.watchScopeMoved();
    void closeOut(id, at);
  };

  /** The work a terminal is a member of, if it is one. */
  const at = (ref: string): MemberAt | undefined => {
    const member = members.at(ref);
    if (member === undefined) return undefined;
    const work = value.works.get(member.work);
    if (work === undefined || work.state.kind !== "open") return undefined;
    return { id: member.work, work, member };
  };

  const openAt = (id: WorkId): Work => {
    const work = value.works.get(id);
    if (work === undefined) {
      throw new WorkRefusal(
        "unknown-work",
        `There is no piece of work called ${JSON.stringify(id)} — read the \`works\` resource for the ones kolu is keeping, and open one with \`work_open\` (host, repo and branch) if this is new.`,
      );
    }
    if (work.state.kind !== "open") {
      throw new WorkRefusal(
        "work-ended",
        `«${work.title}» has ended (${work.state.outcome.kind}), so nothing joins it or is noted on it until it is opened again — \`work_open\` on the same host, repo and branch brings it back as it stands.`,
      );
    }
    return work;
  };

  const activeRefs = (): ReadonlyArray<string> =>
    [...members.all()]
      .filter(([, one]) => value.works.get(one.work)?.state.kind === "open")
      .map(([ref]) => ref);

  /** THE SCOPE OF PR OBSERVATION, and the only statement of it: the branches
   *  whose pull requests are watched are the works IN PROGRESS whose key is a
   *  branch on a machine, and nothing else.
   *
   *  A FINISHED WORK IS NOT WATCHED. The forge can end a work (a merge, a
   *  close) but it cannot bring one back: once a work is over, kolu stops
   *  asking about its branch, and the only ways back are a person pressing
   *  Reopen on the card and `work_open` on the same key. The alternative —
   *  a leg per finished branch, polling a forge every 30 s for twenty works
   *  nobody is doing — buys a transition nobody asked for.
   *
   *  The key IS the answer — it carries the host, the repository and the
   *  branch — so nothing here re-derives a work's identity from a member's
   *  record. Git is asked in the root it said for the key (`rootOf`: a HELD
   *  work's is not its old folder); a key whose root git has not said is
   *  asked in the folder it was written with, which is how git comes to say
   *  one.
   *
   *  WHICH PULL REQUEST is asked about follows what the work HOLDS: while it
   *  holds an open one, that number and nothing else, so another pull request
   *  on the same head cannot answer for it; otherwise its branch's, which is
   *  how it finds the next one. */
  const branchWatches = (): ReadonlyArray<BranchWatch> => {
    const watches: BranchWatch[] = [];
    for (const [id, work] of value.works) {
      if (work.state.kind !== "open") continue;
      // A WATCH is not watched: a pull request and a checkout are facts about
      // a branch.
      const key = work.key;
      if (key.kind !== "branch") continue;
      const held = heldPr(work);
      const pr: WatchedPr =
        held.kind === "open"
          ? { kind: "number", number: held.pr.number }
          : { kind: "of-branch" };
      watches.push({
        work: id,
        host: key.host,
        repo: Option.getOrElse(rootOf(key), () => key.repo),
        branch: key.branch,
        pr,
      });
    }
    return watches;
  };

  /** THE LAST TERMINAL WENT — said once, and never as an ending. */
  const emptied = (id: WorkId): void => {
    const work = value.works.get(id);
    if (work === undefined || work.state.kind !== "open") return;
    if (members.ofWork(id).length > 0) return;
    deps.noTerminals(id, work);
  };

  const leave = (ref: string, why: "closed" | "released" | "gone"): void => {
    const found = at(ref);
    members.forget(ref);
    deps.records.schedule("members");
    deps.worksMoved();
    deps.watchScopeMoved();
    if (found === undefined) {
      changed();
      return;
    }
    save(found.id, leaveWork(found.work, { terminal: ref, why, at: nowIso() }));
    changed();
    emptied(found.id);
  };

  /** THE OPEN WORK, other than `except`, on the same host, repository root
   *  and branch as `key` — `kolu-work`'s `runningOn`, rule 5's own test —
   *  where git has said the root ({@link rootOf}). */
  const openOnBranch = (
    key: Work["key"],
    except: WorkId,
  ): Option.Option<readonly [WorkId, Work]> =>
    key.kind !== "branch"
      ? Option.none()
      : Option.flatMap(rootOf(key), (root) =>
          runningOn(
            value.works,
            { host: key.host, root, branch: key.branch },
            except,
          ),
        );

  /** A RE-KEY, written — inside the kept-files queue, so no keep or sweep is
   *  in flight, and with NO WAIT between its decision and its record: a move
   *  renames the folder (synchronously, `WorkFiles.move`) and writes the
   *  record in the same turn, so the store cannot change in between and no
   *  folder is ever carried back. */
  const rekeyNow = (id: WorkId, root: string): RekeyDone => {
    const before = value.works.get(id);
    if (
      before === undefined ||
      before.key.kind !== "branch" ||
      before.key.repoBy.kind === "git"
    )
      return { kind: "nothing" };
    if (closing.has(id)) return { kind: "deferred" };
    const first = rekeyed(value, id, root, nowIso());
    const rekey = first.rekey;
    // STILL HELD FROM THE SAME ROOT: nothing to write, and nothing for a
    // reader to redraw — a held work is asked again on every answer.
    if (
      rekey.kind === "held" &&
      !rekey.ended &&
      before.key.repoBy.kind === "held" &&
      before.key.repoBy.root === root
    )
      return rekey;
    if (rekey.kind === "moved") {
      // THE FILES FIRST. A record under the new id beside a folder under the
      // old one is a folder the next sweep deletes; so a move that fails
      // leaves the work where it is, and the next answer tries again.
      try {
        deps.workFiles.move(workDirOf(id), workDirOf(rekey.to));
      } catch (err) {
        deps.log.error(
          { err, work: id, to: rekey.to },
          "kolu-server: the conductor could not carry a work's kept files to the id git's root names — the work stays under its old key, and is re-keyed at the next answer",
        );
        return { kind: "deferred" };
      }
      // ... and the record, in the same turn as the decision.
      commit(first.value.works, first.value.members);
      deps.views.move(id, rekey.to);
      const pr = livePrs.get(id);
      if (pr !== undefined) {
        livePrs.delete(id);
        livePrs.set(rekey.to, pr);
      }
      deps.records.schedule("members");
    } else {
      const ending = first.value.works.get(id);
      // ENDED BECAUSE ITS BRANCH ALREADY RUNS AS ANOTHER OPEN WORK: the
      // ordinary ending — its members leave, its open questions are
      // dropped, its files are kept — and NO CAP: a re-key never removes a
      // work or its kept files. The list then holds ONE MORE finished work
      // than the cap, until the next ordinary ending, start or restore caps
      // it.
      if (rekey.ended && ending !== undefined) end(id, ending, false);
      else commit(first.value.works, first.value.members);
    }
    changed();
    deps.worksMoved();
    deps.watchScopeMoved();
    return rekey;
  };

  const forKey = (
    key: ParsedWorkKey,
  ): Option.Option<readonly [WorkId, Work]> => {
    const id = workIdOf(key);
    return Option.orElse(openOnBranch(key, id), () =>
      Option.map(
        Option.fromUndefinedOr(value.works.get(id)),
        (work): readonly [WorkId, Work] => [id, work],
      ),
    );
  };

  return {
    members,
    all: everyWork,
    get: (id) => Option.fromUndefinedOr(value.works.get(id)),
    at,
    openAt,
    leave,
    save,
    changed,
    publishWorks,
    publishReadings,
    prRead: (id, reading) => {
      livePrs.set(id, reading);
      publishPrs();
    },
    setCodeView: (id, view) => {
      if (!value.works.has(id)) {
        throw new WorkRefusal(
          "unknown-work",
          `kolu holds no piece of work called ${JSON.stringify(id)}, so there is no Code view of it to keep — it may have ended and dropped off the finished list, or been declined.`,
        );
      }
      deps.views.set(id, view);
    },
    memberRefs: activeRefs,
    branchWatches,
    persisted: () => Object.fromEntries(value.works),
    read: () => [...inProgress(everyWork()), ...finished(everyWork())],
    openAsks: () =>
      inProgress(everyWork()).flatMap(([, work]) => openAsks(work)),
    forKey,
    unrooted: (host, branch) =>
      [...value.works].flatMap(([id, work]) =>
        work.key.kind === "branch" &&
        work.key.host === host &&
        work.key.branch === branch &&
        work.key.repoBy.kind !== "git"
          ? [{ id, repo: work.key.repo, open: work.state.kind === "open" }]
          : [],
      ),
    rekey: (id, root) => serial(() => rekeyNow(id, root)),
    openFor: ({ key, title, request }) => {
      const found = forKey(key);
      if (Option.isSome(found)) {
        const [id, held] = found.value;
        // THE SAME WORK, AS IT STANDS. An ended one comes back open, decisions
        // and timeline whole; an open one — at this key's id, or kept under
        // its old key while this branch's root was held — is handed back
        // untouched, and the caller asks only the setup questions that have
        // no answer.
        if (held.state.kind === "open")
          return { id, work: held, created: false, reopened: false };
        const again = reopenWork(held, nowIso());
        setWork(id, again);
        changed();
        // A WORK IN PROGRESS AGAIN: it has no members (the ending took them),
        // and its branch's pull request is watched from now on — so the watch
        // re-chooses its legs off a move nothing else would announce.
        deps.worksMoved();
        deps.watchScopeMoved();
        return { id, work: again, created: false, reopened: true };
      }
      const id = workIdOf(key);
      const work = openWork({ key, title, at: nowIso(), request });
      setWork(id, work);
      changed();
      // ... and the same for a work that has just come into being: it has no
      // members yet, and its PR is watched before it ever gets one.
      deps.worksMoved();
      deps.watchScopeMoved();
      return { id, work, created: true, reopened: false };
    },
    stop: (id, by) => {
      const work = openAt(id);
      const stopped = endWork(work, {
        outcome: { kind: "stopped", by },
        at: nowIso(),
      });
      save(id, stopped);
      changed();
      return stopped;
    },
    reopen: (id) => {
      const work = value.works.get(id);
      if (work === undefined) return openAt(id);
      // ONE BRANCH RUNS AS ONE CARD: a finished work comes back only while
      // no other work is in progress on its branch.
      const running = openOnBranch(work.key, id);
      if (work.state.kind === "ended" && Option.isSome(running)) {
        const [openId, open] = running.value;
        throw new WorkRefusal(
          "branch-open",
          `«${work.title}» cannot be reopened: «${open.title}» (${openId}) is already in progress on the same branch — one branch runs as one card. Carry on with that work, or stop it first.`,
        );
      }
      const again = reopenWork(work, nowIso());
      setWork(id, again);
      changed();
      deps.worksMoved();
      deps.watchScopeMoved();
      return again;
    },
    declined: (id) => {
      const work = value.works.get(id);
      if (work === undefined) return false;
      // NOTHING HAS HAPPENED IN IT: no terminal ever joined, and no pull
      // request was ever seen. A work like that is not an ENDING anybody
      // wants to read about — it is a card that should never have been drawn.
      const happened = work.events.some(
        (one) => one.kind === "joined" || one.kind === "pr-opened",
      );
      if (happened) return false;
      dropWorks([id]);
      changed();
      forgetGone();
      deps.records.now("works");
      // The card never existed, and neither does its watch.
      deps.worksMoved();
      deps.watchScopeMoved();
      return true;
    },
    load: (kept, held, views) => {
      commit(new Map(Object.entries(kept)), restoredAll(held));
      deps.views.load(views);
      // A view whose work the file no longer holds has nothing to stand in.
      // The cap asks the same rule again for the works it drops.
      viewsKeepTheirWorks();
      // THE HISTORY IS CAPPED BEFORE ANYTHING IS PUBLISHED, and the smaller
      // record is written once: a second start has nothing to trim and writes
      // nothing.
      if (capHistory()) deps.records.now("works");
    },
    restore: (kept, held, views) => {
      const before = [...members.all().keys()];
      commit(new Map(Object.entries(kept)), restoredAll(held));
      deps.views.restore(views);
      // THE CAP RUNS BEFORE ANYTHING IS PUBLISHED here too.
      const capped = capHistory();
      publishWorks();
      publishReadings();
      // The kept files of works this snapshot never had are unreachable from
      // here on, and a view whose work the snapshot lacks has nothing to
      // stand in: the one rule takes both. The cap's own sweep already asked
      // it when it dropped anything, and swept the same set.
      if (!capped) forgetGone();
      // NOT on the throttle: a restore's whole point is that what was there is
      // gone, and a window where the file still holds it is a window where the
      // next boot undoes the restore.
      deps.records.now("works");
      deps.records.now("members");
      deps.worksMoved();
      deps.watchScopeMoved();
      const still = new Set(activeRefs());
      return before.filter((ref) => !still.has(ref));
    },
    membersDetail: () =>
      [...members.all()]
        .filter(([, one]) => value.works.get(one.work)?.state.kind === "open")
        .map(([ref, one]) => ({
          ref,
          work: one.work,
          role: one.role,
          name: one.name,
          agent: one.agent,
          joined: one.joined,
        })),
    join: (id, ref, role, how) => {
      const work = openAt(id);
      const already = members.at(ref);
      // A TERMINAL ALREADY IN THIS WORK KEEPS THE ROLE IT WAS GIVEN FIRST, and
      // keeps what kolu already knows about it.
      if (already?.work === id) return;
      // A WATCH IS ONE TERMINAL: its own, as `other`. Anything else would be
      // a second terminal kolu counted as its to type into, or a role on a
      // terminal nothing runs (`kolu-work`'s store rule 6).
      if (
        work.key.kind === "watch" &&
        (ref !== watchedRef(work.key) || role !== "other")
      ) {
        throw new WorkRefusal(
          "watch-one-terminal",
          ref === watchedRef(work.key)
            ? `«${work.title}» is a watch of ${ref}, and a watch runs nothing: adopt it as \`other\`.`
            : `«${work.title}» is a watch of ${watchedRef(work.key)} alone — a watch is one terminal, the person's own. Open a piece of work for ${ref} instead, or watch it on its own.`,
        );
      }
      // ONE PLANNER, ONE IMPLEMENTOR. Refused rather than written: a store
      // with two is one `parseStore` would not read back, and the caller is
      // owed the sentence that says which terminal already has the part.
      const taken = members.inRole(id, role);
      if (taken !== undefined && role !== "other") {
        throw new WorkRefusal(
          "role-taken",
          `«${work.title}» already has ${taken} as its ${role} — a piece of work has one planner and one implementor. Give this terminal the other role, or open a piece of work of its own for it.`,
        );
      }
      // ... and one doing something ELSE leaves that first: a terminal does
      // one piece of work at a time, and a member of two works is two cards
      // claiming the same agent.
      if (already !== undefined) leave(ref, "released");
      const at = nowIso();
      save(
        id,
        joinWork(value.works.get(id) ?? work, { terminal: ref, role, at }),
      );
      members.set(ref, joinedMember({ work: id, role, joinedAt: at }, how));
      changed();
      deps.records.schedule("members");
      deps.worksMoved();
      deps.watchScopeMoved();
    },
    /** One sentence for every way a take over can be about the wrong terminal:
     *  it belongs to no work in progress, it has left, or its work is a
     *  `watch` (the person's own terminal, which kolu never types into) or has
     *  no mode decided yet. */
    driven: (ref) => {
      const found = at(ref);
      // NOBODY drives a terminal that is a member of nothing — the same word
      // the record's own reading answers for a work kolu does not run.
      const driver = Option.match(Option.fromUndefinedOr(found), {
        onNone: (): Driver => "nobody",
        onSome: (one) => driverOf(one.work, ref, Option.some(one.member)),
      });
      if (found === undefined || driver === "nobody") {
        throw new WorkRefusal(
          "not-driven",
          `kolu's Conductor is not driving ${ref}, so there is nothing to take over or hand back — only a member of a piece of work in progress that kolu runs (mode full or trivial) is driven.`,
        );
      }
      return { ...found, driver };
    },
    handover: (ref, what) => {
      const found = at(ref);
      if (found === undefined) return;
      const stamp = nowIso();
      save(
        found.id,
        what === "taken-over"
          ? takeOverRecord(found.work, ref, stamp)
          : handBackRecord(found.work, ref, stamp),
      );
      changed();
    },
    tidyHost: (host) => {
      // THE RECORD'S PART OF "WHICH CLOSES ASK" IS {@link verdictWaiting}: a
      // work the machine already answered "not yet" for. A work with NO
      // verdict is not asked — its ending starts the first attempt, and
      // sweeping the finished works of an upgrade would be a delete nobody
      // asked for.
      for (const [id, work] of value.works) {
        if (hostOf(work) !== host || !tidyMayRun(work)) continue;
        // A WORK ALREADY BEING RETIRED IS TOLD, even before it has a verdict:
        // the close may be the very thing the attempt is waiting on, and
        // `tidy` turns this into one more attempt after it.
        if (verdictWaiting(work) || tidying.has(id)) void tidy(id);
      }
    },
  };
};
