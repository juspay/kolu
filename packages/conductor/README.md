# kolu-conductor

The **Conductor**'s server half: one Claude conversation over the [Agent Client
Protocol](https://agentclientprotocol.com) for a whole fleet, as a package kolu
mounts.

Three things make the conversation work and they are all here:

- **the host** (`startConductorHost`) — owns the ACP child and the transcript,
  translates the harness's two refusals into the two errors a caller branches
  on, and WIRES the modules below, one per thing that moves on its own clock;
- **the record** (`./persisted`) — what survives a restart, and the re-validation
  that refuses a transcript with holes in it rather than drawing one. Its
  session id is resumed only when the rows since the last break show a turn:
  the agent writes nothing for a session until its first prompt, so one nobody
  spoke into is opened again in silence rather than "lost" with a notice;
- **the standing prompt** — what the agent is told on the first turn, and again
  around a compaction (the harness says when, off the engine's `compacts`).
  The words are in [`src/teaching.md`](src/teaching.md), a Markdown file of
  sections, lists and tables, read when kolu-server starts (a missing or
  malformed file stops the boot) and sent as the Markdown it is. Each rule is
  said once; a rule about one kolu tool lives in that tool's description. The
  memory follows the rules (`memoryBlock.ts`), so a change to what is
  remembered calls the harness's `teachAgain` and the next message carries it;
- **the memory** (`memoryStore.ts`) — what the human approved, the proposals
  waiting on them, and the declined ones a proposal is checked against. The
  agent only proposes (`proposeMemory`, one transcript row
  `kolu:memory:<id>` each); the human's `approve` / `decline` / `save` /
  `remove` / `importEntries` are the only writes to the entries, and a
  proposal is never in the memory block until one of them says so.
- **compactions** — each one the agent reports is one `compaction` row, minted
  here (`kolu:compaction:<id>`) and updated in place from running to done or
  failed, with the usage it began at and its summary; a row still running
  when its agent went away is settled as failed at the next spawn. Where the
  agent compacts is read from `ConductorDeps.compactsAt` at each spawn: a
  number, or Model limit (no setting sent, and no point for the harness). That
  one choice builds the leg, the harness's `compacts` when there is one, and
  the cell's `compactsAt`, so the cell says what the running agent was started
  with.

The `koluSurface` members a browser subscribes to are here too (`./surface`),
because an implementation of "what `conductor.prompt` does" belongs with the
thing that does it.

### The modules the host wires

| module | what moves it |
| --- | --- |
| `conductor.ts` | the CONVERSATION — the ACP child, the transcript, the restart fence, `publishState`, and the facade that returns `ConductorHost` |
| `workStore.ts` | the works and their members as ONE value, assigned only through `kolu-work`'s `parseStore`, KEYED BY `WorkId`: idempotent `openFor` (an ended work reopens; an open work kept under its old key answers its branch), join/leave/save, `stop`/`reopen` (refused while another work runs the branch), `rekey` (`kolu-work`'s `rekeyed`, with the Code view, live PR and kept files carried along — never a removal, so the one finished work its own ending can leave over the cap goes at the next ending, start or restore), ordinary ending (drop members and open questions, cap at `FINISHED_KEPT` — sweeping the kept files and forgetting the Code views of what falls off — then keep files without delaying the cap), load and restore (cap before anything is published, and sweep kept files), the driver lock, and publish-what-moved (one helper, an equivalence per collection) |
| `memberStore.ts` | what kolu knows about each member terminal, by fleet ref — ONE location; the watch's six fields are listed at the write (`members.ts`'s `saved`), because the row carries the model's half too |
| `members.ts` | pure: what a reading MEANS for a member (`MemberWatchSchema`, `observed`, `spokenTo`) |
| `observation.ts` | the observation vocabulary alone (`WatchObservation`, `WatchGit`, `WatchPr` with its `WatchPrState` and `WatchEnded`, `BranchWatch` with its `WatchedPr`) — a leaf both rule modules read |
| `readings.ts` | pure: a host's frames → one `WatchObservation` per member terminal |
| `observing.ts` | pure `ringEvent` / `prEvents` / `fileEvents` / `toldEvents` + the ONE pass per reading that applies them |
| `wakes.ts` | when news reaches a turn: the held queue (`@kolu/acp-harness`'s `holding`, the slot discipline both products share), the one-flight flush, the failure episode, the `told` write-back |
| `asking.ts` | kolu's own questions: minted, recorded on the work and SAID in the transcript, answered later from any face — nothing waits on a person, and the answer leaves as news through one sink |
| `askNews.ts` | what a settled ask says — to its transcript row and to the Conductor — and the drop that an ending performs, read by `asking` and by the writer alike |
| `attachments.ts` | a prompt's files on their way up, and the rule that reaps them |
| `recordWrites.ts` | how often any of it hits disk — one leading-edge timer, one flag per record |
| `workFiles.ts` | the port kolu-server implements over padi — a work's files, listed on its host and copied in when it ends |
| `retire.ts` | the port kolu-server implements over padi for a MERGED work's worktree: one careful, unforced removal on the machine the work runs on (`git.worktreeRetire`), which kolu knows by a verdict — removed, kept with a reason, or absent |
| `persisted.ts` | the six records a restart reads (works, members, memory, where each work's Code view was left, the conversation's own record, the transcript), decoded through `kolu-work`'s `parseStore` so a store that breaks an invariant fails with the sentence naming it, and the re-validation that refuses a file with holes in it. The conversation's own record carries `taught` — whether the standing prompt has already gone out in the session it names — because the agent's memory of it outlives the subprocess holding it, and a restart that assumed nothing taught a chat in progress again |
| `memoryStore.ts` · `memoryBlock.ts` | the memory's single writer (propose, approve, decline, save, remove, import, restore) and the `# [kolu] What you remember` block the standing prompt ends with |
| `awayBlock.ts` | pure: the `# [kolu] Away` block the standing prompt carries between the rules and the memory — the human is here, or away since when until when — ALWAYS present, so the Conductor never reads "here" out of a missing block, and read at the moment the rules go out |
| `awayDigest.ts` | pure: the one notice kolu writes when Away ENDS — by the person or by the clock; how long it lasted (a duration: the server does not know the browser's time zone), a `Decided` line per decision the Conductor made since, oldest first (read off `kolu-work`'s `madeForYou`, filtered to this Away), a line pointing the human at “Decided for you” on the works board to read them back, a `Waiting on you` line per `needsYou` item, and the declined own questions and waiting memory proposals; one line even when nothing happened |
| `deadline.ts` | arms the end watch: one chained, `unref`'d timer for ONE instant, waiting at most a minute at a time and re-reading the wall clock on each wake, so a machine that slept through the instant notices within a minute of waking; the first wait is armed before the call returns (so the callback never runs inside it) and an instant that is not a finite time throws at once; `now` and `setTimer` are injectable for tests. A leaf, not a shared package: a bounded algorithm, and `kolu-conductor` cannot import `kolu-server`'s delivery timer, whose unit is a repeating schedule boundary |
| `workCodeViewStore.ts` | where each work's Code view was left (its mode and the file open in each mode), keyed by `WorkId`: an equal write is dropped, a view lives exactly as long as its work (the work store says when one may be made and when one goes), and a restore writes at once |
| `kolu.ts` | WHAT A TOOL CALL MEANS TO KOLU: the reading a card is drawn from (one per tool the fleet face serves, each gated on `isTerminalId`), the fold of a call's two frames, and the `Fleet` — the terminals this conversation has created or typed into, in first-touch order. `conductor.ts` hands the reader to `@kolu/acp-harness` as its `readCall` and computes the fleet out of what it reads |
| `aboutBlock.ts` | the `[kolu] about …` lines a message carries above the words, composed here and handed to the harness as the body a person's message is sent under |
| `wakeText.ts` · `teaching.ts` · `surface.ts` · `transcriptStream.ts` | what the agent reads, what it is taught, and what a browser subscribes to |

## The works, the watch, the hold and the wake

A PIECE OF WORK is the thing kolu stores (`kolu-work`: the record, the event
vocabulary, the pure folds). This host owns the LIVE half — opening one,
putting its questions to the human, watching its member terminals, and
appending what it observes.

- **The works** (`works` / `openWork` / `askAboutWork` / `joinWork` /
  `leaveWork` / `stopWork` / `reopenWork` / `markDecisions` / `note`) — kept
  in memory in the
  order they were opened, keyed by `WorkId`, and saved under `config.json`'s
  `works` key — `kolu-work`'s `Work`, unadorned. Opening is IDEMPOTENT: a key
  kolu already holds answers that work as it stands (an ended one comes back
  open, its decisions and timeline whole) and asks only the setup questions
  with no answer, so no caller can make a second card for one branch. A work
  OUTLIVES the conversation that opened it: `clearSession` wipes the chat and
  keeps every work, dropping only the questions that chat was holding.
- **Membership is a map of its own**, keyed by terminal, so a terminal is in
  at most one work and a work that ends drops its members in the same write.
  Losing terminals never ends a work: an open work with no members says "no
  terminals" on its card and the Conductor is woken ONCE with exactly that,
  and `work_adopt` re-joins existing terminals with a role.
- **Where each work's Code view was left** is a record of its own beside the
  works (`workCodeViews`, `setWorkCodeView`): the mode and the file open in
  each mode, keyed by `WorkId`, saved under `config.json`'s `workCodeViews`
  key. A view lives exactly as long as its work: the work store refuses one
  for a work it does not hold, and drops it when the work goes.
- **What kolu knows about each member TERMINAL** is its own key beside them,
  `members` (ref → `MemberWatch`, `./members.ts`): the name kolu last saw,
  whether an agent was ever seen in it, the level the conversation has already
  been TOLD about, HOW it joined (`created` · `created-run` · `asked`),
  whether anything has been said to the agent in it, and whether a command was
  ever seen running in it. Beside the works rather than inside them because it
  is a fact about a terminal rather than part of what a work is, it moves every
  time a host is read, and a reader of the record is never handed it. A
  member lends its work NOTHING: where it stands is the terminal's, and the
  work's folder (`Work.worktree`) is written by ONE door,
  `observedCheckout` — git's answer, on the key's host, for where the key's
  branch is checked out (a watch's, by the reading of its own terminal) — so
  a work's files are findable after its terminals are gone and never read
  from another branch's folder. A key git never named (`as-written`, or
  `held` under an old key) is re-keyed on that same answer first
  (`rekeyWork`, which carries the conversation's rows and held news too).
- **The setup is DECISIONS.** `work_open` carries the questions; they are
  recorded on the work and said in the transcript as ONE row that NAMES it,
  and nothing waits on the answer — the Conductor's turn ends, and whoever
  answers (card, chat, reader, pop-out) wakes it with what they said. The
  mode, the harness and model per role and what to do on green are READINGS
  of those decisions (`kolu-work`'s `setupOf`); the HOST is part of the work's
  key rather than a decision, and `work_open` takes it beside the repo and the
  branch. A setup that does not ask what its mode needs — or offers words
  `modeOf`/`onGreenOf` cannot read — is refused with `WorkRefusal` before the
  work exists. Declining the setup of a work nothing has happened in REMOVES
  it; a decline on one a terminal joined is recorded, and the work stays open.
- **kolu offers the harness and the model.** `work_open` NAMES a role's
  harness and model questions and nothing more: kolu words them, the form draws
  their options live, and `openWork` / `answerWork` / `startOf` judge against
  `ConductorDeps.offer` — a `KoluOffer`: the harnesses this kolu carries, what
  a harness offers on the work's host (`models`, the host's word — `listed`,
  `unlisted`, or `unavailable` in its own words when it could not list just
  now), how that harness takes a model (`launch`, which runs no harness), and
  whether that host has a harness to choose at all, which kolu-server reads off
  its agent-distro listing and that host's padi. A setup asking a harness for a
  host whose agents are not ready is refused `agents-not-ready` before
  anything exists. A `given` harness or model, and every answer to one, is
  judged where it is recorded (`kolu-work`'s `unofferedAnswers`), refused
  `not-offered` naming each answer that is not an option. A list the host
  could not read refuses nothing: the person chose knowingly, beside its
  words. A typed model asks for no list at all.
- **A saved answer is judged again, by the same rule.** `startOf` is what a
  planner or implementor starts on: its saved harness and model judged against
  the offer — or `not-offered`, naming which answer and why, so nothing is
  typed into a terminal on an answer kolu no longer offers — and the host's
  `launch` for that harness. A start never depends on a list: a picked model
  is checked against one only when the host can read it, and how the harness
  takes a model is `launch`'s word. `openWork` asks a refused question AGAIN
  (only unanswered keys are asked otherwise), its words saying what the old
  answer was and why it no longer stands; one `work_open` reads the host once
  for its `given` answers and its saved ones together.
- **The open questions are TWO lists, and what needs you is one reading.**
  `publishState` publishes the conversation's own open elicitations as
  `ConductorState.openAsks` and every question still open on a work in
  progress as `ConductorState.workAsks` — derived from the works' decisions,
  published and never written back. Two lists because a browser must know
  which a question is the moment it appears: a work's question reaches it
  before that work's record does, and read as the conversation's it would be
  rung by the wrong rule. What NEEDS the human is the one reading over the
  works themselves (`kolu-work`'s `needsYou`: a question, or a green PR handed
  over), and the bell, the OS badge, the tab's count and the palette read it;
  `openAsks` is what the conversation adds to it, the questions that belong to
  no work and so have no card.
- **Away is the conversation's, not a work's.** `setAway` takes one of two
  requests — `{ kind: "away", hours }` for one of `AWAY_HOURS` (1, 2, 4, 8,
  12) and `{ kind: "back" }` — never through the agent, so it works while the
  conversation is down or busy. Away stamps `since` and `until` from ONE
  reading of the clock and starts the end watch (`./deadline.ts`); asking for
  it while it is already on does nothing, and so does coming back while it is
  off. `ConductorState.away` is `null` or `{ since, until, turnedAway }`, saved
  as `away` on the conversation's own record (`persisted.ts`, a decoding
  default of `null`; 1.69.0's rung gave every saved Away an end) and restored
  AFTER the session, the rows and `taught`, because ending an Away whose time
  passed writes a summary row and marks the rules as owed.
  **One `endAway(by)` ends it** — the press (`"you"`), the watch, a decision
  door that found the clock past `until`, or the restore (`"time"`) — clearing
  the switch and the decline bookkeeping, stopping the watch, writing
  `./awayDigest.ts`'s notice, re-teaching the way a memory change does
  (`teachAgain`, or `taught = false` with no harness up), publishing and
  saving. The two doors that decide something read the clock themselves
  (`awayNow()`), so a question arriving in the minute after a late timer, or
  after a machine slept, goes to the person instead. While it is on, every
  elicitation the harness reports — the Conductor's own question tool, a
  permission request — is answered `null` once, and left out of the published
  `openAsks` while kolu is declining it. It is counted on
  `away.turnedAway` and said in the chat only when the answer comes back
  `true`; one already gone (`false`) is neither, and one that fails is said in
  the chat with its reason and published open again. `askAboutWork` answers
  `kolu-work`'s `WorkAsked`.
- **A message says what it is ABOUT.** `prompt` takes `ConductorMention`s, each
  a terminal (`host/id`, its name, cwd and intent) or a piece of work (the
  `WorkId` it is filed under and the title it had when the message went), and
  `./aboutBlock.ts` puts them above the words as `[kolu] about`
  lines. They are rows of the transcript, so a reload still says what a message
  named, and `teaching.md` says what a work line means: read that id in `works`
  and answer about it.
- **The reading** (`./readings.ts`, pure) — what ONE host's frames mean:
  padi's urgency fold, that host's roster and the records read on it become
  one observation per member terminal (its level, its name, the agent in it,
  padi's foreground answer and the git fact). The PULL REQUEST is not among
  them: it belongs to the work's branch, and `prReading` (same module) folds
  padi's `pullRequest` reading for that branch instead. kolu-server owns the
  subscriptions; this owns what they SAY.
- **The merge answer is its own fact, and a draft has none** (`mergeOf` and
  `prReading`, in `./readings.ts`). A check event means the rollup and
  nothing else. Whether the PR is a draft is GitHub's `isDraft`: GitHub
  retired the `DRAFT` value of `mergeStateStatus` in 2021 and now works a
  draft's merge state out as if it were ready, so a green draft says
  `CLEAN`. So the reading is two arms: `draft`, with no merge answer to read,
  or `ready` with `mergeOf`'s — GitHub's `mergeStateStatus` read into `can`
  or `cannot` with a reason (`blocked`, `review` when the review decision
  wants one, `behind`, `conflicts`, and `draft` for the retired word), or
  `unsettled` for `UNKNOWN`. `observing.ts` records a `draft-state` event
  when the draft word CHANGES for an open PR, and a `merge-state` event, for
  a ready PR only, when the answer for a PR at a commit
  CHANGES — `unsettled` too, so a push never inherits the last commit's
  answer and GitHub recomputing one takes back the `can` it had. A reading
  with no merge state at all (`unreported`, a padi older than the field)
  records nothing. A reading whose PR has no address is `broken`
  (`prReading` answers a sum, never throws): it is refused, as an error, for
  the one work it was about, and the watch goes on serving every other.
  Green is read by `kolu-work` off both facts, about the same commit — merge
  `can` and no check running or red, on a PR that is not a draft — so the
  card, the timeline, the stages and the Conductor's `works` resource agree
  without asking again.
- **The decision** (`./members.ts`, pure) — one reading of one member becomes
  a wake level or nothing:
  - `working` forgets what we were told, so the next stop is news again;
  - `ready` — an agent that has COME UP and has not been spoken to rings this
    instead of `stopped` the first time it is idle: a fresh agent at its
    prompt has not ended a turn, it is waiting for one;
  - `stopped` · `asking` — the ordinary two, once each until the terminal
    moves;
  - `asleep` · `cut-off` — a terminal an agent was seen in was put to sleep,
    or parked because kolu restarted the terminal host under it; rings once
    and the member STAYS, because waking or restoring it brings it back. The
    member writes down what its agent was doing then (`cut`: `mid-turn` when
    the conversation was last told nothing or `asking`, else `idle`), kept
    across a second sleep or a kolu-server restart. The member also remembers
    the start stamp of the kaval it last ran under (`kaval`, read by the
    watcher off padi's `daemonStatus`; a host whose kaval is not `connected`
    gives no readings): a live reading under another stamp, or `resuming` on
    a member nothing has marked, applies that same loss first and records the
    same `cut-off` event, because kolu parks and restores in one tick and the
    watch may never see the terminal parked. That loss also makes a `resumed-*`
    already told news again;
  - `resumed-mid-turn` · `resumed-idle` — the agent came back from that. A
    resumed agent reads as whatever its transcript ended on, so while `cut` is
    `mid-turn` every agent reading rings `resumed-mid-turn` once (and
    `working` resets nothing) until the Conductor speaks to it; an `idle` cut
    rings `resumed-idle` (`ready` for an agent nobody briefed). A live
    terminal with no agent yet and an exact restore target reads `resuming`
    and rings nothing, unless the resume command ran and gave the prompt back
    (`exited`);
  - `ended` — a terminal kolu opened WITH a command whose command ran (a
    non-shell foreground was seen) and gave the prompt back with no agent ever
    detected: the brief never started. padi exposes the foreground process and
    agent detection and NO exit status, so a command that fails before any
    non-shell foreground is sampled (`omp: command not found`, answered by the
    shell itself) is not detectable and does not ring;
  - a shell never rings otherwise, a terminal that goes away rings only if an
    agent was ever seen in it (and LEAVES the work either way), and a level
    equal to `told` does not ring twice. That last rule is what makes a
    restart quiet.
- **The timeline** — everything observed is appended through `kolu-work`'s
  transitions: a level change that rings is the same word on the card
  (`ready` · `stopped` · `asking` · `exited` · `asleep` · `cut-off`, and
  `resumed` for both ways back); every file under a
  member's `.waterfall/`, at any depth (`kolu-common/workFiles`' one walk,
  first 200 entries), that `filesSeen` does not already hold becomes a
  `file` event, listed off a level change rather than a timer; and the PR —
  ONE per work, HELD by number: `takesPr` is the one rule for whether a
  reading is this work's (the branch only FINDS a pull request; while an open
  one is held only its number can move the work, and one that ended is taken
  up only when the forge says it ended at or after `openSince`), and `heldPr`
  is that reading of none / open / ended. The watch asks by number once a work
  holds one (`BranchWatch.pr`). A reading (`observedPr`, fed by kolu-server's
  per-work leg over padi's `pullRequest` stream) is compared with the
  TIMELINE and never with the last reading: `prOf(work)` for the number, its
  state and what it last said about the checks and the merge at which commit.
  A check event is recorded when the rollup's word CHANGES for that PR at that
  commit (the real CI run turning a passed rollup pending again is news; the
  next poll of the same word is not), and a PR recorded before kolu kept
  addresses learns its own (`linkPr`). A reading of a pull request this work
  does not take never reaches the card: a work holding an open one keeps its
  own, and one holding none is published as having none. So a poll that says
  what kolu already knows records nothing, a restart records nothing twice,
  and a push — a new head — records a run of its own. A work with NO terminals is still watched,
  which is what makes a Conductor-merged work end: the script merges and
  closes its terminals seconds later (#2376). THE ONLY ENDINGS are the forge's
  two — merged or closed — and a **Stop** (the card's button, the Conductor's
  `work_stop`), which is the one a person or the Conductor chooses. Nothing
  kolu merely fails to see ends anything, and nothing the forge says brings a
  work back: a finished work's branch is not watched at all (`branchWatches` is
  the one statement of that scope), so **Reopen** on the card — or `work_open`
  on the same key — is the way back.
- **The end** — the work's open questions are recorded as dropped and its
  members removed in the same write as the ending, and the history is capped
  at the twenty most recently finished: a count over the records, so it runs
  whatever the host does, and what falls off has its kept files deleted and
  its Code view forgotten. Then its files are listed and copied into kolu
  (`WorkFiles`, implemented by kolu-server), so the plan outlives the
  worktree. The same cap runs at startup and on a restore, before anything is
  published and with the smaller record written once.
- **The worktree, after a merge** — a work that ended MERGED is tidied once
  its files are safe. The attempt's precondition is `kolu-work`'s
  `tidyMayRun`, and the rule for which CLOSES re-ask is `verdictWaiting`
  beside it: its `.waterfall/` is listed and copied again, and if that copy is
  complete the machine is asked to retire the folder (`WorktreeRetire`, padi's
  `git.worktreeRetire`). A kept verdict whose reason is WAITING — a terminal
  or a program still inside, a host that did not answer — is asked again
  every time the Conductor closes a terminal on that host (`closedTerminal` →
  `tidyHost`); a final one is a sentence on the card. Not a closed work, not a
  stopped one, not a work in the repository's main folder, and not a work that
  ended before this change and has no verdict: kolu never asks about those.
- **The baselines** — a state the Conductor itself caused is never news.
  `saidTo(ref)`, which the fleet face calls when `agent_say` lands its keys,
  withdraws that terminal's held slot and re-baselines `told` at the level it
  stands at; a member that joined by being `asked` for baselines on its first
  reading, and the tool's own answer tells the Conductor what it was found in.
  Without the two, `agent_say` — which returns on the keystrokes, before the
  agent flips to working — would wake the Conductor about the agent it has
  just briefed.
- **The hand-off** — the same `saidTo(ref)` records a `told` event on the
  member's work (`toldEvents`) exactly when the word hands the work over:
  to a planner or an implementor that is not holding it. An answer to an
  agent that is asking, a second word to one still at work, and any word to
  an `other` member hand nothing over and record nothing; whether it does is
  `kolu-work`'s one rule (`handsOver`). The card's stage is who holds the
  work, so this is the record it is read from.
- **The hold** (`@kolu/acp-harness`'s `holding`) — while a turn runs, news
  WAITS: one slot per terminal, newest only, kept in the position the first one
  took, withdrawn when that terminal goes back to working. A turn the agent
  started by itself counts: the harness's `phase` is `working` through it, by
  the agent's own word. On every turn
  boundary — however the turn ended, a cancel included — everything waiting
  leaves as ONE wake, which is one `harness.hostTurn(...)`: one row with N
  events, in the Conductor's own voice rather than a person's. Held news is
  memory only: a restart re-reads the world instead of replaying a queue about
  one that has moved on.
- **The account** (`./wakeText.ts`, pure) — what the agent is actually handed:
  who speaks, each terminal as `host/id` with the work it belongs to and the
  part it plays ("the planner of «…»"), its name, host, agent and how it
  stands, and what to do about it — read the screen, answer with `agent_say`,
  then end the turn. A wake a PROGRAM that is not an agent rang (`wakeEventOf`
  in `./wakes.ts`, off the reading's `program`) names the program and says it
  reported blocked, failed or done — never "its agent is asking", and never
  the program's own line, which is untrusted terminal output.
- **A wake that could not go** — one `notice` row naming the terminals still
  waiting and why, the news put back, and an event-driven retry with no timer:
  the next time the conversation goes idle, the next time the agent comes up,
  or the next reading from the watcher. One notice per failure episode.
- **A wake whose turn was ended unanswered** — the conversation cancels a turn
  of kolu's that the agent said it was idle over for a minute, when nothing
  else is in flight (`TurnEnded.stuck`, `@kolu/acp-harness`). Its news goes back on the list
  (a terminal that rang again since keeps its newer news), the `told` its
  delivery wrote is taken back, and the next wake carries it — once.

A wake MAY start the agent (that is the feature); reading the works may not
(`works()` is bookkeeping). kolu-server holds the subscriptions that produce
those frames (`conductor/watcher.ts`, scoped to `memberRefs()`), and only for
refs on CONNECTED hosts — a host that is not answering says nothing about its
terminals, and `gone` for one of them would be a lie.

## What kolu brings to the shared conversation

The conversation itself is [`@kolu/acp-harness`](../acp-harness)'s, and it
names no product. These are the five things kolu hands it, each a fact about
kolu rather than about the protocol:

| handed in | what it is |
| --- | --- |
| one `http` MCP server | kolu's fleet face, served in-process by kolu-server on loopback (`ConductorDeps.fleetMcp`), which is how ONE conversation reaches terminals on every host. The bearer token rides its headers |
| `readCall` | `./kolu.ts` — what a tool call MEANS to kolu, one reading per tool the fleet face serves, each gated on `isTerminalId`. The `Fleet` is computed from what it reads |
| the body under a message | `./aboutBlock.ts`'s `[kolu] about …` lines, so a message says which terminals and which pieces of work it is about |
| the three policies | `whenNewSession: "divide"`, `whenLoadRefused: "fresh"`, `whenReplayed: "drop"` — kolu persists its own rows, so it keeps them across a break and throws the agent's replay away |
| the files | `./attachments.ts` spools a prompt's bytes in frame-sized pieces to a path under kolu's state directory, because base64 on the prompt frame closes the tab's socket. The harness reads the bytes off that path |

And one thing kolu does with what comes back: a sign-in that succeeds
**restarts the agent** into the conversation that was live when it was asked
for (`reloadAgent` is the same restart for a signature made outside kolu). The
harness opens nothing itself — a signature reaches an adapter only through a
fresh `initialize` — so re-entering the conversation is this package's move.

## Why a package

The same argument `kolu-mcp` makes one shelf over: **a face kolu mounts is not
kolu-server's inside.** kolu-server is a web server, a host map and a state
ladder; that it also supervises a Claude subprocess is a separate concern on a
separate clock — ACP's — and the wall is what keeps a protocol bump out of the
file that serves the websocket.

## The mount

The dependency arrow points **out** and never back. This package reads
`@kolu/acp-harness`, `@kolu/acp`, `kolu-common`'s schema and `kolu-agents`'
registry, and knows nothing about kolu-server. Everything server-owned is
**pushed in** at the mount — `packages/server/src/conductor/live.ts`:

| pushed in | why it is the server's |
| --- | --- |
| `store` · `storePath` · `stateRoot` | kolu has one state ladder and one state directory, and they are kolu-server's |
| `fleetMcp` · `proveFleetMcp` | the loopback MCP door, and the `initialize` that proves it — the MCP SDK's pin, not ACP's |
| `publish` | the served cell's writer; importing the ctx would be a cycle |
| `compactsAt` | the person's preference, in the store kolu-server owns |
| `home` · `hostName` | facts about the machine kolu-server is running on |
| `spawn` | the composition root is the one place that knows a conversation is a subprocess |

`packages/server/src/seal.test.ts` holds the wall in both directions: arm (g)
fails if a file here imports kolu-server, and fails again if kolu-server reaches
past this package's published doors.

## What deliberately did not move

- **The wire schema** stays in `kolu-common` — the browser reads it too, and a
  browser must not import a package that spawns subprocesses.
- **The migration rung** and the `PersistedStateSchema` key stay in
  `packages/server/src/stateLadder.ts` and `stateShape.ts`: kolu has one
  ladder and it has one home — rung `1.53.0` is where every pre-key store is
  folded into this model (works grouped by key become one, members re-keyed
  into the one map, `abandoned` becomes open again), and rung `1.58.0` is
  where every saved mention gains the `kind` that tells a terminal from a
  work. The record's own schema is this package's export, which is the half
  that describes the data rather than the file.
- **The UI** is `packages/client/src/conductor/`.
- **No test lane of its own.** The Conductor's suites are composition tests — the
  host against the real fleet MCP door and the real tool registry — so they run
  in `packages/server`'s. Stubbing the door to relocate them is exactly the drift
  one of those tests exists to stop: an imitation answered `400`, the proof
  passed on it, and a door that could serve nobody looked healthy.
