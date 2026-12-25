import type { ProcessMemory } from "kolu-common/surface";
import { MIB } from "@kolu/byte-units";
import { processMemoryMiBEqual, surfaces } from "kolu-common/surface";
import { describe, expect, it } from "vitest";

/** A readout with all three processes `ok`; override per test. */
function mem(over: Partial<ProcessMemory> = {}): ProcessMemory {
  return {
    serverRssBytes: 100 * MIB,
    padi: { status: "ok", rssBytes: 20 * MIB },
    kaval: { status: "ok", rssBytes: 30 * MIB },
    ...over,
  };
}

describe("surfaces map — two siblings (the W1 padi seam)", () => {
  it("serves exactly the kolu / surfaceApp siblings — terminalWorkspace retired", () => {
    // The dormant `terminalWorkspace` sibling was retired: the client reads padi's
    // `terminals` collection, and pulam-tui dials the pulam daemon directly, so
    // kolu-server's copy had zero consumers. kolu-server adds `padi` locally.
    expect(Object.keys(surfaces).sort()).toEqual(["kolu", "surfaceApp"]);
    expect(Object.keys(surfaces)).not.toContain("terminalWorkspace");
  });

  it("koluSurface serves only kolu-server's OWN non-terminal cells — no terminal-derived member", () => {
    const spec = surfaces.kolu.spec as {
      cells?: Record<string, unknown>;
      collections?: Record<string, unknown>;
      events?: Record<string, unknown>;
    };
    // Every terminal-derived wire member — `session`, `activityFeed`, `terminalList`,
    // and the `terminalExit` event — relocated onto `padiSurface` (the W1 padi
    // seam). koluSurface keeps only kolu-server's OWN cells: `preferences`,
    // `processMemory`, `padiLink` (kolu-server's live view of its binding to padi
    // — a #1034 honesty leg, server-authored, NOT a terminal member),
    // `processStartedAt` (the server + padi boot times the rail renders as uptime),
    // `daemonInventory` (the read-only host-daemon enumeration the Kaval/Padi
    // dialogs list — presentation/diagnostic data, NOT a terminal member), and
    // `forwards` (PRT2's open port forwards — listeners in the kolu-server
    // PROCESS, so a fact about this server rather than about any host's
    // terminals, even when the far end of one is a remote host's port), and
    // `viewerMode` (the browser's raw OS light/dark reading — an observation
    // about the VIEWER, and the second input to the new-terminal policy
    // kolu-server derives; a terminal never appears in it), and
    // `agentDistroListing` (the harnesses THIS kolu's build's agent-distro
    // package brings, read once off the floor — a build fact, not a host's),
    // and `agentProfiles` (whether each profile of the Agents setting builds,
    // as kolu-server's delivery finds when it locks and builds them HERE),
    // and `conductor` (kolu's ONE supervising conversation — hosted HERE
    // because its hands reach every host at once, where a padi can only see
    // its own terminals; what it drives is terminals, but the member is a
    // conversation this process owns). Its COLLECTIONS ride with it — `works`,
    // `workMembers` and `memberReadings`, the pieces of work that conversation
    // is running and what kolu has read off each member terminal, `workPrs`,
    // each work's own pull request as its branch's watch read it, and
    // `workCodeViews`, where a person left each work's Code view: facts about
    // a WORK rather than about a terminal, published per key because a reader
    // of one has no business re-receiving the others. No events; the one
    // STREAM is that conversation's transcript.
    expect(Object.keys(spec.cells ?? {}).sort()).toEqual([
      "agentDistroListing",
      "agentProfiles",
      "conductor",
      "conductorMemory",
      "daemonInventory",
      "forwards",
      "padiLink",
      "preferences",
      "processMemory",
      "processStartedAt",
      "viewerMode",
    ]);
    expect(spec.cells?.session).toBeUndefined();
    expect(spec.cells?.activityFeed).toBeUndefined();
    expect(spec.cells?.terminalList).toBeUndefined();
    expect(Object.keys(spec.collections ?? {}).sort()).toEqual([
      "memberReadings",
      "workCodeViews",
      "workMembers",
      "workPrs",
      "works",
    ]);
    expect(spec.events).toBeUndefined();
    const streams = (
      surfaces.kolu.spec as { streams?: Record<string, unknown> }
    ).streams;
    expect(Object.keys(streams ?? {})).toEqual(["conductorTranscript"]);
  });

  it("koluSurface's only procedures move the forward map and deliver agents", () => {
    // koluSurface had NO procedures before PRT2 — every mutation the client made
    // rode padi's per-host surface. These are here rather than there because
    // they act from kolu-SERVER's own machine: the listener a forward opens is a
    // socket in this process, and agent delivery runs from this machine to
    // every host (kolu-server reads upstream's index, builds each profile here,
    // and ships them).
    const spec = surfaces.kolu.spec as {
      procedures?: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(spec.procedures ?? {})).toEqual([
      "forwards",
      "agentDistro",
      "conductor",
    ]);
    expect(Object.keys(spec.procedures?.forwards ?? {}).sort()).toEqual([
      "cancel",
      "create",
    ]);
    expect(Object.keys(spec.procedures?.agentDistro ?? {})).toEqual([
      "deliver",
    ]);
    // The verbs that ASK the one conversation for something. The cell beside
    // them is read-only, which is why every write is here.
    expect(Object.keys(spec.procedures?.conductor ?? {})).toEqual([
      "prompt",
      "attach",
      "cancel",
      "answer",
      "answerWork",
      "signIn",
      "signInInput",
      "signInCancel",
      "askSignIn",
      "reloadAgent",
      "setOption",
      "newSession",
      "clearSession",
      "takeOver",
      "handBack",
      // The two endings nobody observed, and the way back from one: a work is
      // stopped and reopened from its card.
      "stopWork",
      "reopenWork",
      // ...and the human's read mark on what was decided for them.
      "markDecisions",
      // ...and the Away switch, which moves kolu's own state.
      "setAway",
      // ...and where a person left a work's Code view, which asks the agent
      // nothing either.
      "setWorkCodeView",
      // ...and the one that runs BECAUSE there is no conversation: putting a
      // remembered record this build cannot read back in a state it can.
      "recoverStore",
      // The human's choices on the Conductor's memory, which ask the agent
      // nothing either.
      "approveMemory",
      "declineMemory",
      "saveMemory",
      "deleteMemory",
      "importMemory",
      // ...and bringing over what the agent remembered on its own, which is a
      // message to the conversation.
      "importOwnMemory",
    ]);
  });
});

describe("processMemoryMiBEqual", () => {
  // The cell carries all three server-side processes (kolu-server + padi + kaval);
  // it dedups at whole-MiB granularity across every one so a sub-MiB wobble on any
  // process never re-publishes to every connected client.
  it("treats sub-MiB wobble as equal (so the cell doesn't re-publish)", () => {
    expect(
      processMemoryMiBEqual(
        mem(),
        mem({
          serverRssBytes: 100 * MIB + 1024,
          padi: { status: "ok", rssBytes: 20 * MIB + 1024 },
        }),
      ),
    ).toBe(true);
  });

  it("treats a whole-MiB move on any process as a change", () => {
    expect(
      processMemoryMiBEqual(mem(), mem({ serverRssBytes: 101 * MIB })),
    ).toBe(false);
    expect(
      processMemoryMiBEqual(
        mem(),
        mem({ padi: { status: "ok", rssBytes: 21 * MIB } }),
      ),
    ).toBe(false);
    expect(
      processMemoryMiBEqual(
        mem(),
        mem({ kaval: { status: "ok", rssBytes: 31 * MIB } }),
      ),
    ).toBe(false);
  });

  it("treats a status flip (ok → absent / error) as a change", () => {
    expect(
      processMemoryMiBEqual(mem(), mem({ kaval: { status: "absent" } })),
    ).toBe(false);
    expect(
      processMemoryMiBEqual(
        mem({ kaval: { status: "absent" } }),
        mem({ kaval: { status: "error" } }),
      ),
    ).toBe(false);
    // Two absent (or two error) readings carry no number — equal.
    expect(
      processMemoryMiBEqual(
        mem({ kaval: { status: "absent" } }),
        mem({ kaval: { status: "absent" } }),
      ),
    ).toBe(true);
  });
});
