import { describe, expect, it } from "vitest";
import { devinDbPath, devinStoreDir } from "./config.ts";

describe("devinStoreDir", () => {
  it("treats DEVIN_SESSIONS_DIR as Devin's data root, measured in 3000.16.16", () => {
    expect(devinStoreDir({ DEVIN_SESSIONS_DIR: "/tmp/devin-data" })).toBe(
      "/tmp/devin-data/cli",
    );
    expect(devinDbPath("/tmp/devin-data/cli")).toBe(
      "/tmp/devin-data/cli/sessions.db",
    );
  });

  it("lets kolu's fixture override name the cli directory directly", () => {
    expect(
      devinStoreDir({
        KOLU_DEVIN_CLI_DIR: "/fixture-cli",
        DEVIN_SESSIONS_DIR: "/tmp/devin-data",
      }),
    ).toBe("/fixture-cli");
  });
});
