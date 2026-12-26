import { describe, expect, it } from "vitest";
import { isFloatingDock } from "./dockPosture";

describe("isFloatingDock", () => {
  it("reserves canvas space for the expanded cards dock in tiled mode", () => {
    expect(isFloatingDock("tiled", "cards")).toBe(false);
  });

  it("keeps the collapsed rail floating in tiled mode", () => {
    expect(isFloatingDock("tiled", "rail")).toBe(true);
  });

  it("always reserves canvas space in maximized mode", () => {
    expect(isFloatingDock("maximized", "cards")).toBe(false);
    expect(isFloatingDock("maximized", "rail")).toBe(false);
  });

  it("honors forceFloating for non-flex mounts like the empty canvas", () => {
    expect(isFloatingDock("tiled", "cards", true)).toBe(true);
    expect(isFloatingDock("maximized", "cards", true)).toBe(true);
  });
});
