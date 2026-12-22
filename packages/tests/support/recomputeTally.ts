/**
 * **WHAT THE SCREEN RECOMPUTED DURING ONE STEP**, counted from Solid's own
 * records rather than judged by a threshold.
 *
 * The Solid-diagnostics check (`solidDevBuild.ts`) fails a scenario on a
 * finding. Four of the engine's codes are switched off there because they
 * read the clock (`SOLID_ATTRIBUTION_OPTIONS`, `kolu-common/solidDiagnostics`),
 * so a scope that re-runs on every key and gives the same answer each time is
 * invisible to it. The engine still hands a record to anyone who listens:
 * one `rerun` per re-run of a memo or an effect's compute half, one `flush`
 * per scheduler drain (`@solidjs/signals` `dist/types/core/attribution.d.ts`,
 * `RerunEvent` and `FlushEvent`). This module folds those two into a tally a
 * step can take and print.
 *
 * It judges nothing. `KOLU_E2E_RECOMPUTE=1` turns it on for whatever scenario
 * runs; with it unset no script is added to the page and no hook reads one.
 */

/** Is this run counting recomputation? `KOLU_E2E_RECOMPUTE=1` says so; any
 *  other value is a caller bug and fails rather than quietly running
 *  uncounted (the same reading as `KOLU_E2E_SOLID_DEV`). */
export function recomputeTallyEnabled(): boolean {
  const raw = process.env.KOLU_E2E_RECOMPUTE;
  if (raw === undefined) return false;
  if (raw === "1") return true;
  throw new Error(
    `KOLU_E2E_RECOMPUTE must be "1" (count what each step recomputes) or unset, got "${raw}"`,
  );
}

/** The global the page-side fold answers on. */
export const RECOMPUTE_TALLY_GLOBAL = "__koluRecomputeTally";

/** One direct cause of a scope's re-runs: the name of the signal, memo or
 *  store leaf that changed, and how many of the scope's runs named it. */
export interface TallyCause {
  readonly name: string;
  readonly count: number;
}

/** Every scope that shares a kind and a name, as one row. A component
 *  rendered twelve times gives twelve nodes under one name, so `nodes` is
 *  how many of them ran and `runs` is what they ran between them. */
export interface TallyRow {
  readonly kind: string;
  readonly name: string;
  /** Distinct `nodeId`s that re-ran. */
  readonly nodes: number;
  readonly runs: number;
  /** Runs that produced the value they already had: `changed === false`
   *  under `phase === "plain"`. A held or optimistic run is never counted
   *  here, since Solid does not call those waste either. */
  readonly unchanged: number;
  /** Sum of `selfMs` over every run, and over the unchanged ones. */
  readonly selfMs: number;
  readonly unchangedSelfMs: number;
  /** The three most frequent direct causes, most frequent first. */
  readonly causes: readonly TallyCause[];
}

/** What one `take()` answers: everything since the take before it. */
export interface RecomputeTally {
  readonly flushes: number;
  /** Sum of each drain's `durationMs`, and the longest single one. */
  readonly flushMs: number;
  readonly worstFlushMs: number;
  /** Scopes created inside the drains (`FlushEvent.created`). */
  readonly created: number;
  readonly reruns: number;
  readonly unchanged: number;
  readonly rows: readonly TallyRow[];
}

/**
 * THE PAGE-SIDE FOLD, as the source text of one `function (observe) { … }`
 * expression. Text and not a compiled function for the reason
 * `solidObserveInitScript` states: tsx's esbuild would wrap a named function
 * in a `__name(…)` the page does not have. That script calls it with the
 * `OBSERVE` the client hands over, beside its own diagnostics subscription.
 *
 * It keeps counts only: no record is retained, so a long scenario costs the
 * page one small object per distinct scope name between two takes.
 */
export function recomputeTallySource(): string {
  return `function (observe) {
  var totals;
  var rows;
  var reset = function () {
    totals = { flushes: 0, flushMs: 0, worstFlushMs: 0, created: 0, reruns: 0, unchanged: 0 };
    rows = new Map();
  };
  reset();
  observe.records.subscribe("rerun", function (event) {
    var key = event.nodeKind + " " + event.nodeName;
    var row = rows.get(key);
    if (row === undefined) {
      row = {
        kind: event.nodeKind,
        name: event.nodeName,
        ids: new Set(),
        runs: 0,
        unchanged: 0,
        selfMs: 0,
        unchangedSelfMs: 0,
        causes: new Map(),
      };
      rows.set(key, row);
    }
    row.ids.add(event.nodeId);
    row.runs += 1;
    row.selfMs += event.selfMs;
    totals.reruns += 1;
    if (event.changed === false && event.phase === "plain") {
      row.unchanged += 1;
      row.unchangedSelfMs += event.selfMs;
      totals.unchanged += 1;
    }
    for (var i = 0; i < event.causes.length; i++) {
      var cause = event.causes[i].name;
      row.causes.set(cause, (row.causes.get(cause) || 0) + 1);
    }
  });
  observe.records.subscribe("flush", function (event) {
    totals.flushes += 1;
    totals.flushMs += event.durationMs;
    if (event.durationMs > totals.worstFlushMs) totals.worstFlushMs = event.durationMs;
    totals.created += event.created;
  });
  window[${JSON.stringify(RECOMPUTE_TALLY_GLOBAL)}] = {
    take: function () {
      var taken = totals;
      taken.rows = Array.from(rows.values(), function (row) {
        var causes = Array.from(row.causes, function (entry) {
          return { name: entry[0], count: entry[1] };
        });
        causes.sort(function (a, b) {
          return b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
        });
        return {
          kind: row.kind,
          name: row.name,
          nodes: row.ids.size,
          runs: row.runs,
          unchanged: row.unchanged,
          selfMs: row.selfMs,
          unchangedSelfMs: row.unchangedSelfMs,
          causes: causes.slice(0, 3),
        };
      });
      reset();
      return taken;
    },
  };
}`;
}

/** How many rows the printed block shows. The whole tally is in
 *  `reports/recompute.ndjson`; the block is what a person reads in passing. */
const PRINTED_ROWS = 15;

const ms = (value: number): string => value.toFixed(1);

function rowWords(row: TallyRow): string {
  const causes =
    row.causes.length === 0
      ? ""
      : ` <- ${row.causes.map((cause) => `${cause.name} x${cause.count}`).join(", ")}`;
  return `  ${row.runs} runs (${row.unchanged} unchanged) on ${row.nodes} node(s), ${ms(row.selfMs)} ms (${ms(row.unchangedSelfMs)} ms unchanged): ${row.kind} ${row.name}${causes}`;
}

/** One step's tally as the block the harness prints: a header with the
 *  totals, then the {@link PRINTED_ROWS} rows that ran most, ties by name. */
export function tallyWords(
  tally: RecomputeTally,
  at: { scenario: string; step: string },
): string {
  const header = `recompute in "${at.scenario}" at step "${at.step}": ${tally.flushes} flushes, ${ms(tally.flushMs)} ms (worst ${ms(tally.worstFlushMs)} ms), ${tally.reruns} re-runs (${tally.unchanged} unchanged), ${tally.created} created`;
  const most = [...tally.rows]
    .sort(
      (a, b) =>
        b.runs - a.runs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    )
    .slice(0, PRINTED_ROWS);
  return [header, ...most.map(rowWords)].join("\n");
}
