// @vitest-environment happy-dom
/**
 * The line under a work's title wears the Dock's identity colours — the same
 * hue for the same repository and branch as the Dock's own display projection
 * gives a terminal there — and carries the Dock's PR pip only while the work's
 * own PR reading has its PR live.
 */

import { LOCAL_LOCATION } from "@kolu/padi-client/surface";
import type { TerminalMetadata } from "@kolu/padi-client/surface";
import type { PrInfo } from "anyforge/schemas";
import type { PrResult, TerminalId } from "kolu-common/surface";
import { ABOUT_WORK, type Work } from "kolu-work";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import { buildTerminalDisplayInfos } from "../terminal/terminalDisplay";
import { terminalKey } from "@kolu/terminal-vocab/terminalKey";
import { workPrOf } from "./workPr";
import WorkSubtitle from "./WorkSubtitle";

const work = (key: Work["key"]): Work => ({
  key,
  title: "Add CSV export",
  events: [],
  decisions: [],
  startedAt: "2026-01-01T09:00:00.000Z",
  state: { kind: "open" },
  worktree: { kind: "unread" },
});

const BRANCH_WORK = work({
  kind: "branch",
  host: "local",
  repo: "/srv/code/tidepool",
  branch: "feat/csv-export",
  repoBy: { kind: "git" },
});

/** The same work, with #412 on its timeline. */
const OPENED: Work = {
  ...BRANCH_WORK,
  events: [
    {
      at: "2026-01-01T09:00:00.000Z",
      by: "kolu",
      kind: "pr-opened",
      about: ABOUT_WORK,
      pr: 412,
      title: "Add CSV export",
      url: { kind: "link", href: "https://example.test/pull/412" },
      draft: "ready",
    },
  ],
};

const PR: PrInfo = {
  number: 412,
  title: "Add CSV export",
  state: "open",
  url: "https://example.test/pull/412",
  checks: "pending",
  checkRuns: [],
  reviewDecision: null,
  mergeStateStatus: "UNKNOWN",
  headSha: null,
  isDraft: false,
  closedAt: null,
};

/** A terminal in the same repository on the same branch, as the Dock sees it. */
const DOCK_TERMINAL: TerminalMetadata = {
  state: "active",
  cwd: "/srv/code/tidepool",
  git: {
    kind: "repo",
    info: {
      repoRoot: "/srv/code/tidepool",
      repoName: "tidepool",
      worktreePath: "/srv/code/tidepool",
      branch: "feat/csv-export",
      isWorktree: false,
      mainRepoRoot: "/srv/code/tidepool",
      remoteUrl: null,
      isBare: false,
    },
  },
  location: LOCAL_LOCATION,
  pr: { kind: "absent" },
  agent: null,
  foreground: null,
  ports: { status: "unknown" },
  lastActivityAt: 0,
  promptedAt: null,
} as TerminalMetadata;

let dispose: (() => void) | undefined;
afterEach(() => dispose?.());

/** Mount the line for a work, with the reading filed under its id. */
function mount(one: Work, reading: PrResult | undefined): HTMLElement {
  const host = document.createElement("div");
  dispose = render(
    () => <WorkSubtitle work={one} pr={workPrOf(one, reading)} />,
    host,
  );
  return host;
}

const part = (el: HTMLElement, id: string) =>
  el.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("the line under a work's title", () => {
  it("paints the repository and branch in the hues the Dock gives them", () => {
    const id = "t" as TerminalId;
    const dock = buildTerminalDisplayInfos([
      { id, ...terminalKey(DOCK_TERMINAL), subCount: 1 },
    ]).get(id);
    const el = mount(BRANCH_WORK, undefined);
    expect(part(el, "work-branch")?.textContent).toBe("feat/csv-export");
    expect(
      part(el, "work-branch")?.style.getPropertyValue("--annotation-color"),
    ).toBe(dock?.annotationColor);
    expect(
      part(el, "work-repo-monogram")?.style.getPropertyValue("--repo-color"),
    ).toBe(dock?.repoColor);
  });

  it("carries the PR pip only while the work's own PR is live", () => {
    expect(part(mount(OPENED, undefined), "dock-row-pr-pip")).toBeNull();
    dispose?.();
    const pip = part(
      mount(OPENED, { kind: "ok", value: PR }),
      "dock-row-pr-pip",
    );
    expect(pip?.getAttribute("href")).toBe("https://example.test/pull/412");
  });

  it("says a watch is a watch, with no repository to paint", () => {
    const el = mount(
      work({ kind: "watch", host: "local", id: "a" }),
      undefined,
    );
    expect(part(el, "work-repo-monogram")).toBeNull();
    expect(part(el, "work-branch")).toBeNull();
    expect(part(el, "work-subtitle")?.textContent).toContain("watching");
  });

  it("keeps its parts and its PR words while the record is read again five times", () => {
    // The same work, read again — a fresh record with a fresh key and a
    // fresh timeline, which is what the collection hands a face per frame.
    const reread = (): Work => ({ ...OPENED, events: [...OPENED.events] });
    const [one, setOne] = createSignal<Work>(reread());
    const host = document.createElement("div");
    dispose = render(
      () => <WorkSubtitle work={one()} pr={workPrOf(one(), undefined)} />,
      host,
    );
    const branch = part(host, "work-branch");
    const monogram = part(host, "work-repo-monogram");
    const words = part(host, "work-subtitle")?.textContent;
    // Five, not four: the diagnostic names a memo at four equal publishes.
    for (let read = 1; read <= 5; read += 1) {
      setOne(reread());
      flush();
    }
    expect(part(host, "work-branch")).toBe(branch);
    expect(part(host, "work-repo-monogram")).toBe(monogram);
    expect(part(host, "work-subtitle")?.textContent).toBe(words);
  });
});
