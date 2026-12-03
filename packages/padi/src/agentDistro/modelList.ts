/**
 * THE MODEL LIST A HARNESS GAVE, REMEMBERED PER QUESTION — padi's memory of
 * the last list it actually READ, so a setup form can open on it at once and
 * check it again in the background.
 *
 * THE KEY IS THE QUESTION: the harness, the folder and the agent layer padi
 * serves there (the package's store path, kolu's profiles and the plugin dir).
 * A package update, a profile change or a padi restart is a different key or
 * no key at all, so an old list is never offered as another layer's. The key
 * is compared by value — a string made from those fields — because the lists
 * are held in a `Map`, whose keys are identities.
 *
 * ONE READ AT A TIME PER KEY, SHARED. `agentDistro.models` (kolu-server's
 * answer check) and every open form for the key join the same read through an
 * Effect `Cache`: its lookup is interrupted when the LAST asker leaves, and
 * never when the first one does. A successful read is remembered; a failed one
 * is not, so the last good list is offered again on the next open.
 *
 * MEMORY ONLY. No file, no timer, no time to live: the only thing that keeps a
 * list current is the check every open runs. A new padi starts with nothing.
 */

import type { AgentModels } from "@kolu/agent-distro/models";
import {
  type AgentModelListFrame,
  AgentModelsUnavailable,
} from "@kolu/padi-client/surface";
import { toError } from "@kolu/surface/run-stream";
import type { Fiber } from "effect";
import {
  Cache,
  Duration,
  Effect,
  MutableRef,
  Queue,
  Ref,
  type Scope,
  Stream,
} from "effect";
import { terminalShellEnv } from "../ptyHost/index.ts";
import { ShellEnvUnreadable } from "../ptyHost/shellEnv.ts";
import { agentsNotReadyWords } from "@kolu/agent-distro/status";
import {
  agentDistroSettingStore,
  type AgentDistroReadiness,
  assessAgentDistro,
  onAgentDistroReadiness,
} from "./agentDistro.ts";
import type { AgentLayer } from "./layer.ts";
import { cannotAsk, HERE, runAgentModels } from "./models.ts";

/** HOW MANY QUESTION'S LISTS ARE HELD — a fixed bound, because padi runs for
 *  weeks and a person can walk a repository for every harness. Sixteen is the
 *  shell capture's own capacity (`ptyHost/index.ts`), and the form asks for a
 *  handful of harness-and-folder pairs; past it the oldest question's list
 *  goes. */
const MODEL_MEMORY_KEYS = 16;

/** ONE QUESTION — the harness, the folder and the layer padi serves there. */
interface ModelAsk {
  readonly harness: string;
  readonly cwd: string;
  readonly layer: AgentLayer;
}

/** THE QUESTION AS A KEY, spelled once: the fields that make two asks
 *  different, in a fixed order. Everything keyed by a question — the memory
 *  and the shared read — goes through this. */
const keyOf = (ask: ModelAsk): string =>
  JSON.stringify([
    ask.harness,
    ask.cwd,
    ask.layer.bundle,
    ask.layer.plugins,
    ask.layer.profiles.map((one) => one.path),
  ]);

/** THE ONE ASK PER KEY. The cache keys on identity, so that two askers of the
 *  same question join one read rather than starting two; every asker is
 *  handed the canonical instance for its key. Bounded with the memory. */
const asks = new Map<string, ModelAsk>();

function askFor(ask: ModelAsk): ModelAsk {
  const key = keyOf(ask);
  const known = asks.get(key);
  if (known !== undefined) {
    asks.delete(key);
    asks.set(key, known);
    return known;
  }
  asks.set(key, ask);
  trim();
  return ask;
}

/** The lists that have been read, oldest first (a `Map` keeps insertion
 *  order; re-reading a key re-inserts it at the end). */
const lastRead = new Map<ModelAsk, AgentModels>();

/** Drop the oldest questions past the bound, from both the memory and the
 *  asks behind the shared reads. */
function trim(): void {
  for (const oldest of lastRead.keys()) {
    if (lastRead.size <= MODEL_MEMORY_KEYS) break;
    lastRead.delete(oldest);
  }
  for (const oldest of asks.keys()) {
    if (asks.size <= MODEL_MEMORY_KEYS) break;
    asks.delete(oldest);
  }
}

/** The read asks, keyed by the canonical question: the same question for two
 *  askers is one read, and its entry goes when neither is waiting. */
type Reads = Cache.Cache<ModelAsk, AgentModels, unknown>;
const readsCell: Ref.Ref<Reads | undefined> = Ref.makeUnsafe<Reads | undefined>(
  undefined,
);

const reads: Effect.Effect<Reads> = Effect.gen(function* () {
  const existing = Ref.getUnsafe(readsCell);
  if (existing !== undefined) return existing;
  const made = yield* Cache.make({
    capacity: MODEL_MEMORY_KEYS,
    timeToLive: Duration.zero,
    lookup: readFromHost,
  });
  MutableRef.set(readsCell.ref, made);
  return made;
});

/** Keep `answer` as the list for `ask`, dropping the oldest question past the
 *  bound. A re-read of the same question moves it to the newest slot. */
function remember(ask: ModelAsk, answer: AgentModels): void {
  lastRead.delete(ask);
  lastRead.set(ask, answer);
  trim();
}

/** The remembered list for `ask`, if one was read. */
function remembered(ask: ModelAsk): AgentModels | undefined {
  return lastRead.get(ask);
}

/** ONE READ of a question, as the cache's lookup: the environment a new
 *  terminal there ends up with, then the picker's own answer. The result is
 *  remembered — a read nobody finished (every asker left) never is. A shell
 *  kolu cannot read is the host's declared refusal, in its own words, not a
 *  defect. */
function readFromHost(ask: ModelAsk): Effect.Effect<AgentModels, unknown> {
  return Effect.gen(function* () {
    const env = yield* terminalShellEnv({
      cwd: ask.cwd,
      agents: ask.layer,
    }).pipe(
      Effect.mapError((err: unknown) =>
        err instanceof ShellEnvUnreadable
          ? new AgentModelsUnavailable({
              harness: ask.harness,
              why: err.message,
            })
          : err,
      ),
    );
    const answer = yield* Effect.tryPromise({
      try: (signal) =>
        runAgentModels({
          bundle: ask.layer.bundle,
          cwd: ask.cwd,
          env,
          harness: ask.harness,
          signal,
        }),
      catch: (err: unknown) => err,
    });
    remember(ask, answer);
    return answer;
  });
}

/** The layer's own refusal, in the words the form draws. None when the
 *  question can be asked. */
function refusal(assessed: AgentDistroReadiness): string | undefined {
  if (assessed.kind !== "ready") return agentsNotReadyWords(assessed, HERE);
  return cannotAsk(assessed.layer.bundle);
}

/** `harness`'s models on this host, asked from `cwd` in the environment a new
 *  terminal there gets — A LIST READ NOW, joining the read already in flight
 *  for the same question. A remembered list is never its answer; what it reads
 *  is what the form is shown next time. Interrupting the Effect ends this
 *  asker's part of the read (the run ends when the last asker has gone) and is
 *  not a failure. */
export const listAgentModels = (input: {
  readonly harness: string;
  readonly cwd: string;
}): Effect.Effect<AgentModels, unknown> =>
  Effect.gen(function* () {
    const assessed = assessAgentDistro(agentDistroSettingStore.get());
    const why = refusal(assessed);
    if (why !== undefined)
      return yield* Effect.fail(
        new AgentModelsUnavailable({ harness: input.harness, why }),
      );
    if (assessed.kind !== "ready")
      throw new Error("listAgentModels: a ready host was not ready");
    const cache = yield* reads;
    const read = yield* Cache.get(
      cache,
      askFor({
        harness: input.harness,
        cwd: input.cwd,
        layer: assessed.layer,
      }),
    );
    return read;
  });

/** THE FORM'S LIVE VIEW of one question: the remembered list at once, marked
 *  as being checked, then what the check read — or the host's words. Every
 *  subscription starts a check (joining one already in flight); a layer change
 *  moves the subscription to the new key's snapshot. */
export function modelListStream(input: {
  readonly harness: string;
  readonly cwd: string;
}): Stream.Stream<AgentModelListFrame> {
  return Stream.callback<AgentModelListFrame>((frames) =>
    Effect.gen(function* () {
      const emit = (frame: AgentModelListFrame): void => {
        Queue.offerUnsafe(frames, frame);
      };
      const rekeys = yield* Queue.unbounded<void>();
      /** The key this subscription is showing, so a layer event for the same
       *  layer does not restart a check. */
      let shown: string | undefined;
      let check: Fiber.Fiber<unknown, unknown> | undefined;
      let announced: AgentDistroReadiness | undefined;

      const begin = (
        readiness?: AgentDistroReadiness,
      ): Effect.Effect<void, never, Scope.Scope> =>
        Effect.gen(function* () {
          const assessed =
            readiness ?? assessAgentDistro(agentDistroSettingStore.get());
          const why = refusal(assessed);
          if (why !== undefined) {
            shown = undefined;
            if (check !== undefined) {
              check.interruptUnsafe();
              check = undefined;
            }
            emit({ kind: "failed", why });
            return;
          }
          if (assessed.kind !== "ready")
            throw new Error("modelListStream: a ready host was not ready");
          const ask = askFor({
            harness: input.harness,
            cwd: input.cwd,
            layer: assessed.layer,
          });
          const key = keyOf(ask);
          if (key === shown) return;
          shown = key;
          if (check !== undefined) {
            check.interruptUnsafe();
            check = undefined;
          }
          const was = remembered(ask);
          emit(
            was === undefined
              ? { kind: "asking" }
              : { kind: "checking", models: was },
          );
          const cache = yield* reads;
          check = yield* Effect.forkScoped(
            Cache.get(cache, ask).pipe(
              Effect.match({
                onFailure: (err: unknown) =>
                  emit({ kind: "failed", why: reasonOf(err) }),
                onSuccess: (read: AgentModels) =>
                  emit({ kind: "read", models: read }),
              }),
              Effect.ensuring(
                Effect.sync(() => {
                  if (shown === key) check = undefined;
                }),
              ),
            ),
          );
        });

      // THE LAYER CAN MOVE UNDER AN OPEN QUESTION (a delivery, a profile
      // change): the stream follows it to the new key's remembered list, or
      // asks. The listener is plain; the queue carries it into this fiber.
      const stop = onAgentDistroReadiness((one) => {
        announced = one;
        Queue.offerUnsafe(rekeys, undefined);
      });
      yield* Effect.addFinalizer(() => Effect.sync(stop));

      yield* begin();
      yield* Effect.forkScoped(
        Effect.gen(function* () {
          while (true) {
            yield* Queue.take(rekeys);
            yield* begin(announced);
          }
        }),
      );
    }),
  );
}

/** What a failed read says — the host's declared refusal in its own words, or
 *  a defect's message. */
function reasonOf(err: unknown): string {
  return err instanceof AgentModelsUnavailable ? err.why : toError(err).message;
}

/** The memory is padi's; tests must start from nothing. */
export function __resetModelListForTest(): void {
  lastRead.clear();
  asks.clear();
  MutableRef.set(readsCell.ref, undefined);
}
