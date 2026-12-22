/**
 * The scenario count `just test` caps its browser workers by, held to the
 * real suite: a count that is too low would starve a lane of workers, and one
 * that silently became the whole suite would undo the cap.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { countScenarios, currentSuite } from "./uiProfile";

/** A lane's environment with every variable the profile's filter reads
 *  pinned, so the claim does not depend on the caller's shell. */
const lane = (
  env: Record<string, string | undefined>,
): Record<string, string | undefined> => ({
  CUCUMBER_TAGS: undefined,
  CUCUMBER_SHARD: undefined,
  KOLU_X11CAP: undefined,
  ...env,
});

test("the production lane counts exactly the @shipped-build scenarios", async () => {
  const tagged = currentSuite().pickles.filter((pickle) =>
    pickle.tags.some((tag) => tag.name === "@shipped-build"),
  ).length;
  assert.ok(tagged >= 1, "the suite holds no @shipped-build scenario");
  assert.equal(
    await countScenarios(
      lane({ CUCUMBER_TAGS: "@shipped-build and not @skip" }),
    ),
    tagged,
  );
});

test("a slice of the default suite counts half of it, rounded up", async () => {
  const whole = await countScenarios(lane({}));
  // The default filter really selects a suite, and really filters one.
  assert.ok(whole > 100, `only ${whole} scenarios`);
  assert.ok(whole < currentSuite().pickles.length, "the default tags filter");
  const half = Math.ceil(whole / 2);
  assert.equal(await countScenarios(lane({ CUCUMBER_SHARD: "1/2" })), half);
  assert.equal(await countScenarios(lane({ CUCUMBER_SHARD: "2/2" })), half);
});

test("a shard that is not <index>/<total> is refused", async () => {
  await assert.rejects(
    countScenarios(lane({ CUCUMBER_SHARD: "2" })),
    /CUCUMBER_SHARD is not <index>\/<total>/,
  );
});
