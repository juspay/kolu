import { flush } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The door is PLANNED and then applied: every read it makes happens when the
// plan is made, so a caller inside an effect can plan in its compute. The
// doubles are the plan halves, each handing back the write it decided.
const h = vi.hoisted(() => ({
  planFocusTerminalSilently: vi.fn(),
  focusTerminalSilently: vi.fn(),
  getMetadata: vi.fn(),
  planOpenCodeAt: vi.fn(),
  openCodeAt: vi.fn(),
  planReveal: vi.fn(),
  reveal: vi.fn(),
}));

vi.mock("../terminal/useTerminalStore", () => ({
  useTerminalStore: () => ({
    planFocusTerminalSilently: (id: string) => {
      h.planFocusTerminalSilently(id);
      return { tile: id, land: () => h.focusTerminalSilently(id) };
    },
    getMetadata: h.getMetadata,
  }),
}));

vi.mock("../wire", () => ({
  activeHost: () => ({ kind: "local" }),
}));

vi.mock("./useRightPanel", () => ({
  useRightPanel: () => ({
    planOpenCodeAt: (id: string, mode: string) => {
      h.planOpenCodeAt(id, mode);
      return () => h.openCodeAt(id, mode);
    },
    planReveal: (id: string) => {
      h.planReveal(id);
      return () => h.reveal(id);
    },
  }),
}));

import { paneCodeOwner } from "./hostCodeTab";
import { codeOwner } from "../code-view/codeTabOpenController";
import { createCodeDoor } from "../code-view/codeDoor";
import {
  openInCodeTab,
  pendingOpen,
  planOpenInCodeTab,
} from "./openInCodeTab";

describe("openInCodeTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.getMetadata.mockReturnValue({
      id: "terminal-b",
      parentId: null,
      git: { kind: "repo", info: { repoRoot: "/repo" } },
    });
  });

  it("reads when the plan is made and writes only when it is applied", () => {
    // The deep-link gate plans in its effect's COMPUTE, where a read belongs,
    // and applies in the arm, where a read would be a strict one.
    const apply = planOpenInCodeTab({
      terminalId: "terminal-b",
      ref: { path: "new.ts", startLine: 1, endLine: 1 },
      targetMode: "browse",
    });
    expect(h.getMetadata).toHaveBeenCalledWith("terminal-b");
    expect(h.planFocusTerminalSilently).toHaveBeenCalledWith("terminal-b");
    expect(h.planOpenCodeAt).toHaveBeenCalledWith("terminal-b", "browse");
    expect(h.planReveal).toHaveBeenCalledWith("terminal-b");
    // Nothing has been written yet — not the focus, not the tab, not the
    // visibility, not the request.
    expect(h.focusTerminalSilently).not.toHaveBeenCalled();
    expect(h.openCodeAt).not.toHaveBeenCalled();
    expect(h.reveal).not.toHaveBeenCalled();
    flush();
    expect(pendingOpen()?.ref.path).not.toBe("new.ts");

    apply();
    expect(h.focusTerminalSilently).toHaveBeenCalledWith("terminal-b");
    expect(h.openCodeAt).toHaveBeenCalledWith("terminal-b", "browse");
    expect(h.reveal).toHaveBeenCalledExactlyOnceWith("terminal-b");
    flush();
    expect(pendingOpen()?.ref.path).toBe("new.ts");
  });

  it("names the issuing terminal in every write it makes", () => {
    openInCodeTab({
      terminalId: "terminal-b",
      ref: { path: "new.ts", startLine: 1, endLine: 1 },
      targetMode: "browse",
    });

    expect(h.focusTerminalSilently).toHaveBeenCalledWith("terminal-b");
    // The pane and the reveal are NAMED, never read back off the focus this
    // call just moved — a staged focus write would still answer with the
    // previous pane and tile.
    expect(h.openCodeAt).toHaveBeenCalledWith("terminal-b", "browse");
    expect(h.reveal).toHaveBeenCalledExactlyOnceWith("terminal-b");
    expect(h.focusTerminalSilently.mock.invocationCallOrder[0]).toBeLessThan(
      h.openCodeAt.mock.invocationCallOrder[0] ?? 0,
    );
    // The request is a staged write: the Code view reads it on the next flush.
    flush();
    expect(pendingOpen()?.scope).toMatchObject({
      host: { kind: "local" },
      owner: paneCodeOwner("terminal-b"),
      repoRoot: "/repo",
      mode: "browse",
    });
  });

  it("scopes a split's request to the SPLIT's own repo, not its tile's", () => {
    // The panel follows the focused pane, so a path clicked in a split resolves
    // against that split's repo — the prefix the old panel-owner indirection got
    // wrong.
    h.getMetadata.mockImplementation((id: string) =>
      id === "split-b"
        ? {
            id,
            parentId: "terminal-a",
            git: { kind: "repo", info: { repoRoot: "/split-repo" } },
          }
        : {
            id,
            parentId: null,
            git: { kind: "repo", info: { repoRoot: "/tile-repo" } },
          },
    );

    openInCodeTab({
      terminalId: "split-b",
      ref: { path: "new.ts", startLine: 1, endLine: 1 },
      targetMode: "browse",
    });

    expect(h.focusTerminalSilently).toHaveBeenCalledWith("split-b");
    flush();
    expect(pendingOpen()?.scope).toMatchObject({
      owner: paneCodeOwner("split-b"),
      repoRoot: "/split-repo",
    });
  });

  it("fails loud when the issuing terminal has no repo", () => {
    h.getMetadata.mockReturnValue({
      id: "terminal-b",
      parentId: null,
      git: { kind: "none" },
    });
    expect(() =>
      openInCodeTab({
        terminalId: "terminal-b",
        ref: { path: "new.ts", startLine: 1, endLine: 1 },
        targetMode: "browse",
      }),
    ).toThrow(/terminal-b has no repo/);
  });

  // Two Code views can be mounted at once. A link followed in one view's
  // document must land in THAT view — never move the Right panel's focus, tab
  // or open file, and never be answered by the other view.
  it("a request made in one view's door is seen by that view alone", () => {
    const work = codeOwner("a-caller's-own-kind", "w-1");
    const own = createCodeDoor((mode) => ({
      host: { kind: "local" },
      owner: work,
      repoRoot: "/worktree",
      mode,
    }));
    const panelBefore = pendingOpen();

    own.open({
      ref: { path: "notes.md", startLine: 3, endLine: 3 },
      targetMode: "browse",
    });

    flush();
    expect(own.pending()?.scope).toEqual({
      host: { kind: "local" },
      owner: work,
      repoRoot: "/worktree",
      mode: "browse",
    });
    expect(own.pending()?.ref.path).toBe("notes.md");
    expect(pendingOpen()).toBe(panelBefore);
    expect(h.focusTerminalSilently).not.toHaveBeenCalled();
    expect(h.openCodeAt).not.toHaveBeenCalled();
    expect(h.reveal).not.toHaveBeenCalled();

    const ownBefore = own.pending();
    openInCodeTab({
      terminalId: "terminal-b",
      ref: { path: "new.ts", startLine: 1, endLine: 1 },
      targetMode: "browse",
    });
    flush();
    expect(pendingOpen()?.ref.path).toBe("new.ts");
    expect(own.pending()).toBe(ownBefore);
  });
});
