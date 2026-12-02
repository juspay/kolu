#!/usr/bin/env bash
set -euo pipefail

# Rebuild ../patches/turn-settles-on-its-folded-prompt.patch, for the adapter
# built from ../shim.
#
# The patch is a diff against the pin's compiled `dist/acp-agent.js` AS THE
# BUILD SEES IT when this patch's turn comes: the builder applies `patches/`
# sorted by name with `patch -p1 -F0`, and this file's name sorts after the
# other two, so the bundle it is taken against is the PRISTINE npm extract with
# those two applied first. A diff against the bare extract would not apply at
# `-F0`; a diff against a store build would carry whatever else that build had.
#
# The edit is made the way `../session-list-info/regenerate.sh` makes its own:
# by ANCHOR — the one line it replaces must be found exactly once, or this
# fails with its name — and `diff -u` counts the hunks.
#
#     bash packages/acp-claude/adapter/turn-settles/regenerate.sh

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
patches="$here/../patches"
out="$patches/turn-settles-on-its-folded-prompt.patch"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

version="$(jq -r '.packages["node_modules/@agentclientprotocol/claude-agent-acp"].version' "$here/../shim/package-lock.json")"
if [[ -z "$version" || "$version" == "null" ]]; then
  echo "no pin found in adapter/shim/package-lock.json" >&2
  exit 1
fi
curl -sfSL "https://registry.npmjs.org/@agentclientprotocol/claude-agent-acp/-/claude-agent-acp-$version.tgz" -o "$work/pkg.tgz"
mkdir -p "$work/pkg" "$work/a/dist" "$work/b/dist"
tar -xzf "$work/pkg.tgz" -C "$work/pkg" package/dist/acp-agent.js
echo "source bundle: pristine claude-agent-acp $version"

# THE PATCHES THAT SORT BEFORE THIS ONE, applied as the build applies them.
cp "$work/pkg/package/dist/acp-agent.js" "$work/a/dist/acp-agent.js"
for p in $(cd "$patches" && ls ./*.patch | sort); do
  name="$(basename "$p")"
  [[ "$name" < "$(basename "$out")" ]] || continue
  echo "applying $name"
  (cd "$work/a" && patch -p1 -F0 --quiet <"$patches/$name")
done
cp "$work/a/dist/acp-agent.js" "$work/b/dist/acp-agent.js"

# THE EDIT, by its anchor.
node - "$work/b/dist/acp-agent.js" <<'EDIT'
const fs = require("node:fs");
const path = process.argv[2];
const source = fs.readFileSync(path, "utf8");
const anchor =
  "                        const isAutonomousResult = message.origin != null && AUTONOMOUS_RESULT_ORIGINS.has(message.origin.kind);\n";
const found = source.split(anchor).length - 1;
if (found !== 1) {
  console.error(`anchor for isAutonomousResult found ${found} times, wanted 1`);
  process.exit(1);
}
const replacement = `                        // kolu patch (turn-settles-on-its-folded-prompt): a cycle
                        // that began autonomous but CONSUMED a live turn's prompt
                        // answers that turn. The CLI folds a prompt queued during
                        // the cycle into it at a tool round ("The user sent a new
                        // message while you were working"), echoes it — which
                        // makes it the active turn — and names it in this result's
                        // \`user_message_uuids\`. Filed as autonomous by its origin
                        // alone, the result would leave that turn's session/prompt
                        // unanswered until the next prompt's echo or a cancel's
                        // grace. The join is the SDK's own list of the sends this
                        // cycle consumed; a cycle that consumed none of ours stays
                        // autonomous exactly as before.
                        const consumedLivePrompt = (message.user_message_uuids ??
                            (message.user_message_uuid !== undefined ? [message.user_message_uuid] : [])).some((uuid) => findUnsettledTurn(uuid) !== undefined);
                        const isAutonomousResult = message.origin != null &&
                            AUTONOMOUS_RESULT_ORIGINS.has(message.origin.kind) &&
                            !consumedLivePrompt;
`;
fs.writeFileSync(path, source.replace(anchor, replacement));
EDIT

(cd "$work" && diff -u --label a/dist/acp-agent.js --label b/dist/acp-agent.js a/dist/acp-agent.js b/dist/acp-agent.js >"$out") || [[ $? -eq 1 ]]
echo "wrote $out"
