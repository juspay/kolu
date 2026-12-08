/** Fleet → palette projection — terminal rows and per-host terminal groups
 *  for the unified switcher. Lives next to the fleet index so `createCommands`
 *  only registers the results (not presentation/keying). The host rows
 *  themselves are `hostActions`. */

import {
  type TerminalKey,
  terminalKey,
  terminalKeysOf,
} from "@kolu/terminal-vocab/terminalKey";
import {
  encodeHostKey,
  type HostKey,
  hostKeysEqual as sameHost,
} from "kolu-common/hostKey";
import type { TerminalMetadata } from "@kolu/padi-client/surface";
import type { TerminalId } from "kolu-common/surface";
import { type Accessor, createMemo, flush, mapArray } from "solid-js";
import type {
  PaletteAction,
  PaletteGroup,
  PaletteItem,
} from "../CommandPalette";
import { workspaceSearchText } from "../canvas/dockModel";
import { hostLabel } from "../host/hostChipTone";
import { joinRows } from "@kolu/surface/solid";
import { assignColors } from "../terminal/terminalDisplay";
import { useVisitRecency, visitedAtOf } from "../terminal/visitRecency";
import { padiMap } from "../wire";
import { type FleetTerminalRow, orderHostsActiveFirst } from "./fleetTerminals";

/** Switch host when the row is foreign, then activate. Pure sequencing
 *  extracted so unit tests can spy without mounting the palette.
 *
 *  The switch is LANDED before the activation — RFC 01's callback form,
 *  `flush(() => switchHost(host))` — because `activate` resolves the ACTIVE
 *  host's scope, and a staged switch would have it write this row's id into
 *  the host being left (see `host/selectHostTab.ts`). Both callers — the
 *  palette's fleet rows and the host popover's forward rows — run this from a
 *  click. */
export function selectFleetTerminal(
  rowHost: HostKey,
  rowId: TerminalId,
  active: HostKey,
  switchHost: (host: HostKey) => void,
  activate: (id: TerminalId) => void,
): void {
  if (!sameHost(rowHost, active)) flush(() => switchHost(rowHost));
  activate(rowId);
}

/** WHAT ONE TERMINAL CONTRIBUTES to the switcher, read where that terminal
 *  is: its projected key, its search corpus, its visit, and where it lives.
 *  Every value is PLAIN. The cross-terminal pass below reads only these, so it
 *  subscribes to one row per terminal instead of one field of every terminal. */
export interface FleetPaletteFact {
  readonly host: HostKey;
  readonly id: TerminalId;
  /** Kept live for the row's own display; the plan never reads into it. */
  readonly meta: TerminalMetadata;
  /** The ENCODED key, for lookups; the row carries the decoded `host`. */
  readonly hostKey: string;
  readonly hostName: string;
  readonly recencyAt: number | null;
  readonly group: string;
  readonly label: string;
  readonly searchText: string;
  readonly visitedAt: number;
}

const factOf = (
  row: FleetTerminalRow,
  visits: Parameters<typeof visitedAtOf>[0],
): FleetPaletteFact => {
  const key = terminalKey({ git: row.meta.git, cwd: row.meta.cwd });
  const hostKey = encodeHostKey(row.host);
  return {
    host: row.host,
    id: row.id,
    meta: row.meta,
    hostKey,
    hostName: hostLabel(row.host),
    recencyAt: row.recencyAt,
    group: key.group,
    label: key.label,
    // The suffix is assigned cross-terminal, so it is added by the plan.
    searchText: [
      workspaceSearchText({
        repoName: key.group,
        label: key.label,
        meta: row.meta,
      }),
      hostLabel(row.host),
    ].join(" "),
    visitedAt: visitedAtOf(visits, hostKey, row.id),
  };
};

/** THE SWITCHER'S ROWS AND HOST GROUPS.
 *
 *  ONE COMPUTATION PER TERMINAL, the shape the works section already has: a
 *  row memo reads that terminal's own keys, search fields and visit; the rows
 *  are joined in chunks (`joinRows`); and the cross-terminal work — collision
 *  suffixes, the shared hue map, grouping by host — runs on those plain facts.
 *  Reading the fleet in ONE scope instead makes that scope subscribe to a
 *  field per terminal, so a few hundred terminals cross the development
 *  build's wide-scope judgement (this section is built whether or not the
 *  palette is open). */
export interface TerminalPalette {
  readonly rows: Accessor<readonly PaletteAction[]>;
  readonly groups: Accessor<readonly PaletteGroup[]>;
}

export function terminalPalette(
  fleet: Accessor<readonly FleetTerminalRow[]>,
  hosts: Accessor<readonly HostKey[]>,
  active: Accessor<HostKey>,
  switchHost: (host: HostKey) => void,
  activate: (id: TerminalId) => void,
): TerminalPalette {
  const trail = useVisitRecency();
  const facts = joinRows(
    "terminalPaletteFacts",
    mapArray(
      fleet,
      (row) =>
        createMemo(() => factOf(row(), trail.visits()), {
          name: "terminalPaletteRow",
        }),
      { keyed: false, name: "terminalPaletteByRow" },
    ),
  );

  /** THE CROSS-TERMINAL PASS, over plain facts only: the hue map (bare
   *  group/label, suffixes do not affect colour), the per-host collision
   *  keys, and the host grouping in fleet order. */
  const plan = createMemo(
    () => {
      const all = facts();
      const colors = assignColors(all.flatMap((f) => [f.group, f.label]));
      const order: {
        host: HostKey;
        hostKey: string;
        facts: FleetPaletteFact[];
      }[] = [];
      const byHost = new Map<string, (typeof order)[number]>();
      for (const fact of all) {
        let bucket = byHost.get(fact.hostKey);
        if (bucket === undefined) {
          bucket = { host: fact.host, hostKey: fact.hostKey, facts: [] };
          byHost.set(fact.hostKey, bucket);
          order.push(bucket);
        }
        bucket.facts.push(fact);
      }
      // Collision suffixes are per host: the host chip separates cross-host
      // same-name rows, so only one host's terminals can clash.
      const keys = new Map<string, Map<TerminalId, TerminalKey>>();
      for (const bucket of order)
        keys.set(
          bucket.hostKey,
          terminalKeysOf(
            bucket.facts.map((f) => ({
              id: f.id,
              group: f.group,
              label: f.label,
            })),
          ),
        );
      return { order, colors, keys };
    },
    { name: "terminalPalettePlan" },
  );

  const actionOf = (
    fact: FleetPaletteFact,
    colors: Map<string, string>,
    keys: Map<TerminalId, TerminalKey>,
  ): PaletteAction => {
    const k = keys.get(fact.id);
    if (k === undefined) {
      throw new Error(
        `terminalKeysOf missing id ${fact.id} — map must cover every row`,
      );
    }
    const branchLabel = k.suffix ? `${k.label} ${k.suffix}` : k.label;
    const repoColor = colors.get(fact.group);
    if (repoColor === undefined) {
      throw new Error(
        `assignColors missing repo key "${fact.group}" — map must cover every fleet group`,
      );
    }
    // Same socket as dock/title `annotationColor` — hue of the branch label.
    const annotationColor = colors.get(k.label);
    if (annotationColor === undefined) {
      throw new Error(
        `assignColors missing branch key "${k.label}" — map must cover every fleet label`,
      );
    }
    return {
      kind: "action",
      name: branchLabel,
      description: fact.group,
      onSelect: () =>
        selectFleetTerminal(fact.host, fact.id, active(), switchHost, activate),
      row: {
        kind: "terminal",
        terminalId: fact.id,
        terminalMeta: fact.meta,
        hostKey: fact.host,
        repoName: fact.group,
        repoColor,
        branchLabel,
        annotationColor,
        recencyAt: fact.recencyAt,
        visitedAt: fact.visitedAt,
        // The suffix is its own search token; the corpus was built without it.
        searchText:
          k.suffix === undefined
            ? fact.searchText
            : `${fact.searchText} ${k.suffix}`,
      },
    };
  };

  const rows = createMemo(
    (): PaletteAction[] => {
      const p = plan();
      const out: PaletteAction[] = [];
      for (const bucket of p.order) {
        const keys = p.keys.get(bucket.hostKey) as Map<TerminalId, TerminalKey>;
        for (const fact of bucket.facts)
          out.push(actionOf(fact, p.colors, keys));
      }
      return out;
    },
    { name: "terminalPaletteRows" },
  );

  const groups = createMemo(
    (): PaletteGroup[] => {
      const p = plan();
      const connected = hosts().filter(
        (h) => padiMap.entry(h).state().kind === "connected",
      );
      return orderHostsActiveFirst(connected, active()).map((host) => {
        const hostKey = encodeHostKey(host);
        const bucket = p.order.find((one) => one.hostKey === hostKey);
        const facts = bucket?.facts ?? [];
        const colors = p.colors;
        const keys =
          bucket === undefined
            ? new Map<TerminalId, TerminalKey>()
            : (p.keys.get(hostKey) as Map<TerminalId, TerminalKey>);
        const n = facts.length;
        const countLabel = n === 1 ? "1 terminal" : `${n} terminals`;
        const label = hostLabel(host);
        return {
          kind: "group" as const,
          id: hostKey,
          name: label,
          description: countLabel,
          row: {
            kind: "host" as const,
            hostKey: host,
            context: countLabel,
            searchText: `${label} ${countLabel}`,
          },
          children: (): PaletteItem[] =>
            facts.map((fact) => actionOf(fact, colors, keys)),
        };
      });
    },
    { name: "terminalPaletteGroups" },
  );

  return { rows, groups };
}
