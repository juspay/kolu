#!/usr/bin/env bash
set -euo pipefail

# Rebuild ../patches/session-list-info.patch, for the adapter built from ../shim.
#
# The patch is a diff against the pin's compiled `dist/v1/acp-agent.js` (the
# v1 agent, the one a protocol-v1 client such as kolu reaches), made the
# only way one can be trusted: by EDITING A COPY by its anchors and letting
# `diff -u` count the hunks. Hand-computed hunk headers were precisely the
# recipe three rounds of "corrupt patch" runs sin-ed here; fmt by machine.
#
# Sources:
#   - the helper block spliced before the class = facts.js (the piece that is
#     TESTED, by `packages/acp-claude/src/facts.test.ts`) shipped with
#     `export` off,
#     under a banner that names this regen command;
#   - the NEW listSessions body is the heredoc below, authored by hand for
#     the bundle's names (sanitizeTitle, this.logger, the SDK's readers).
# Anchoring is by the SURROUNDING text, not line numbers, so a pin bump that
# moves the content fails HERE with a visible name — and at the build, which
# is the point of `patch -p1 -F0`.
#
# The bundle the diff is taken from has to be the pin's PRISTINE extract —
# any build found in the store already carries kolu's patches, and a patch
# against them is the four-hunk failure this script's first version taught.
# `../pristine-bundle.sh` fetches it, by the version the lockfile pins.
#
#     bash packages/acp-claude/adapter/session-list-info/regenerate.sh

# WHERE THIS RIG SITS, since the adapter moved into the package that owns it: this directory is
# `packages/acp-claude/adapter/session-list-info/`, so the shim is one up
# (this dir → shim) and the REPOSITORY is four.
# The shim whose lockfile pins the version is this package.s own
# `adapter/shim/package-lock.json`, one lockfile per engine since the split.
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
facts="$here/facts.js"
out="$here/../patches/session-list-info.patch"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# shellcheck source=../pristine-bundle.sh
source "$here/../pristine-bundle.sh"
dist="$(pristine_dist "$here/.." "$work")"

cp "$dist/v1/acp-agent.js" "$work/original.js"

# ── region 1: the helper block, before `export class ClaudeAcpAgent {` ──

first_line="$(grep -n '── reading the opening' "$facts" | head -1 | cut -d: -f1)"

{
  cat <<'BUNDLEHEAD'
/**
 * kolu patch (session-list-info) — GENERATED from adapter/session-list-info/facts.js
 * by `bash packages/acp-claude/adapter/session-list-info/regenerate.sh`. The pairing and the scanning
 * rules are TESTED there; edit THAT file, run the script, and the bundle gets
 * the answer the suite asserts. Editing the text below by hand is the drift
 * this tooling exists to remove.
 */

const sessionListFactsCache = new Map();

// The amortizing state sayTimestampLossOnce asks the caller to hold: one
// line per process, and this is what remembers having said it.
const timestampLossOnce = { told: false };

BUNDLEHEAD
  tail -n +"$first_line" "$facts" | sed -E -e 's/^export //'
} > "$work/helpers.js"

# ── region 2: the new listSessions body ──
cat > "$work/listSessions.js" <<'BODY'
    async listSessions(params) {
        if (params.cwd != null && !path.isAbsolute(params.cwd)) {
            throw RequestError.invalidParams({ cwd: params.cwd }, `\`cwd\` must be an absolute path, but received: ${params.cwd}`);
        }
        const indexed = this.sessionIndex.list(params);
        if (indexed)
            return indexed;
        const offset = sessionListOffset(params.cursor);
        const dir = params.cwd ?? undefined;
        // One more session than the page tells whether a next page exists.
        // `includeWorktrees: false`: a `cwd` filter matches sessions of exactly
        // that directory, not of the other git worktrees of its repository.
        const sdkSessions = await listSessions({
            dir,
            includeWorktrees: false,
            limit: SESSION_LIST_PAGE_SIZE + 1,
            offset,
        });
        const page = this.sessionIndex.hideArchived(sdkSessions.slice(0, SESSION_LIST_PAGE_SIZE));
        // kolu patch (session-list-info), second half — the protocol's own
        // rows beside the two facts each transcript has ready, and the
        // supersession pairing over the page being answered. The helper block
        // above the class is GENERATED from adapter/session-list-info/facts.js;
        // run `bash packages/acp-claude/adapter/session-list-info/regenerate.sh`
        // after editing THAT — the rulebook and its tests live in one place.
        const rows = [];
        for (const session of page) {
            if (!session.cwd)
                continue;
            rows.push({
                entry: {
                    sessionId: session.sessionId,
                    cwd: session.cwd,
                    title: sanitizeTitle(session.summary),
                    updatedAt: new Date(session.lastModified).toISOString(),
                },
                lastModified: session.lastModified,
                facts: await sessionListFactsOf({
                    sessionId: session.sessionId,
                    fileSize: session.fileSize,
                    lastModified: session.lastModified,
                    dir,
                }, {
                    cache: sessionListFactsCache,
                    messages: getSessionMessages,
                    info: getSessionInfo,
                    say: (line) => this.logger.error(line),
                }),
            });
        }
        // The pairing's candidates may not be headless or daemon sessions: a
        // scripted same-directory driver can be the recorded talk just before
        // a clear was, and the line a person is about to click may name the
        // conversation a human was in, not the spawning tool's. It is one
        // more walk of the same project dir, asked for only when at least
        // one listed transcript OPENED BY /clear — the uncommon case it is
        // for. NOTE: listSessions's own answer needs neither walk.
        let detectable = null;
        if (rows.some((row) => row.facts?.clearedAt !== undefined)) {
            detectable = new Set((await listSessions({ dir, includeWorktrees: false, includeProgrammatic: false })).map((info) => info.sessionId));
        }
        const links = pairSupersessions(rows.map((row) => ({
            id: row.entry.sessionId,
            cwd: row.entry.cwd,
            lastModified: row.lastModified,
            clearedAt: row.facts?.clearedAt,
        })), {
            includeId: (id) => detectable === null || detectable.has(id),
            say: (line) => this.logger.error(line),
        });
        // The notes promise ONE logger line the day `SessionMessage`'s
        // timestamp passthrough goes away, and links quietly dying is the
        // signpost's scenario: facts carry the shape, the row list is right
        // here, the amortizing state next to the cache holds having said it.
        sayTimestampLossOnce(rows.map((row) => row.facts), timestampLossOnce, (line) => this.logger.error(line));
        const visible = rows.map(({ entry, facts }) => facts === undefined
            ? entry
            : {
                ...entry,
                _meta: {
                    claudeCode: {
                        messageCount: facts.messageCount,
                        ...(links.has(entry.sessionId) ? { supersededBy: links.get(entry.sessionId) } : {}),
                    },
                },
            });
        return sdkSessions.length > SESSION_LIST_PAGE_SIZE
            ? { sessions: visible, nextCursor: `offset:${offset + SESSION_LIST_PAGE_SIZE}` }
            : { sessions: visible };
    }
BODY

# ── the method the new body REPLACES, as the pin ships it ──
#
# The new body above is upstream's method with kolu's rows added, so it carries
# upstream's lines too. When upstream edits the method, a regenerate would
# write a patch that quietly takes that edit back out. So the pin's method is
# kept here as it was when the body was last fitted, and a pin whose method
# differs stops the script: fit the body to the new method, then copy the new
# method here.
cat > "$work/fitted.js" <<'FITTED'
    async listSessions(params) {
        if (params.cwd != null && !path.isAbsolute(params.cwd)) {
            throw RequestError.invalidParams({ cwd: params.cwd }, `\`cwd\` must be an absolute path, but received: ${params.cwd}`);
        }
        const indexed = this.sessionIndex.list(params);
        if (indexed)
            return indexed;
        const offset = sessionListOffset(params.cursor);
        // One more session than the page tells whether a next page exists.
        // `includeWorktrees: false`: a `cwd` filter matches sessions of exactly
        // that directory, not of the other git worktrees of its repository.
        const sdkSessions = await listSessions({
            dir: params.cwd ?? undefined,
            includeWorktrees: false,
            limit: SESSION_LIST_PAGE_SIZE + 1,
            offset,
        });
        const page = this.sessionIndex.hideArchived(sdkSessions.slice(0, SESSION_LIST_PAGE_SIZE));
        const visible = [];
        for (const session of page) {
            if (!session.cwd)
                continue;
            visible.push({
                sessionId: session.sessionId,
                cwd: session.cwd,
                title: sanitizeTitle(session.summary),
                updatedAt: new Date(session.lastModified).toISOString(),
            });
        }
        return sdkSessions.length > SESSION_LIST_PAGE_SIZE
            ? { sessions: visible, nextCursor: `offset:${offset + SESSION_LIST_PAGE_SIZE}` }
            : { sessions: visible };
    }
FITTED

# ── splice the two regions into a copy by ANCHOR, never by line number ──

# EVERY ANCHOR OCCURS EXACTLY ONCE in the pristine agent, or the splice is not
# attempted: a missing anchor would leave a region out, and a repeated one
# would splice it twice — both are a pin bump moving the code, and both are
# the script's to say, by name, before awk runs.
for anchor in \
  '^import \{ getSessionMessages, listSessions, query, \} from "@anthropic-ai/claude-agent-sdk";$' \
  '^export class ClaudeAcpAgent \{' \
  '^    async listSessions\(params\) \{$'; do
  found="$(grep -cE "$anchor" "$work/original.js" || true)"
  if [[ "$found" -ne 1 ]]; then
    echo "anchor '$anchor' occurs $found times in the pristine dist/v1/acp-agent.js (expected once) — the pin moved the code; fix the script's anchors." >&2
    exit 1
  fi
done

awk '/^    async listSessions\(params\) \{$/{p=1} p{print} p && /^    \}$/{exit}' \
  "$work/original.js" > "$work/shipped.js"
if ! cmp -s "$work/fitted.js" "$work/shipped.js"; then
  echo "the pin's listSessions differs from the one the new body was fitted to — upstream edited the method:" >&2
  diff -u --label fitted --label shipped "$work/fitted.js" "$work/shipped.js" >&2 || true
  echo "fit the BODY heredoc to the shipped method, then replace the FITTED heredoc with it." >&2
  exit 1
fi

awk -v helpers="$work/helpers.js" -v listbody="$work/listSessions.js" '
  BEGIN {
    while ((getline l < helpers) > 0) helper_block = helper_block l ORS
    while ((getline l < listbody) > 0) list_block = list_block l "\n"
    in_list = 0
  }
  # Anchor 0: the SDK import. The v1 agent does not import getSessionInfo
  # (session-titles is its caller); listSessions needs it for the
  # empty-transcript arbiter, so the named import is added.
  /^import \{ getSessionMessages, listSessions, query, \} from "@anthropic-ai\/claude-agent-sdk";$/ {
    print "import { getSessionInfo, getSessionMessages, listSessions, query, } from \"@anthropic-ai/claude-agent-sdk\";"
    next
  }
  # Anchor 1: directly before the class, splice the helpers.
  # The marker has to be unique: one top-level `export class ... {`.
   /^export class ClaudeAcpAgent {/{
    printf "%s", helper_block
  }
  # Anchor 2: the method: replace it through its closing `    }`, by the
  # shape of its own frame: "    async listSessions(params) {" … first
  # following "    }" — the method is self-contained enough across the pin
  # that the FIRST close brace at method indent is its own end.
  /^    async listSessions\(params\) \{$/ {
    in_list = 1
    printf "%s", list_block
    next
  }
  in_list == 1 && /^    \}$/ { in_list = 0; next }
  in_list == 1 { next }
  { print }
' "$work/original.js" > "$work/rebuilt.js"

# THE SPLICE ACTUALLY HAPPENED, asserted the way the pi adapter's `acp/mcp-bridge/regenerate.sh`
# asserts its own — and this is the check the `-F0` at the build CANNOT make.
# Both regions above are spliced by ANCHOR, and an anchor that stops matching
# (which is exactly what a pin bump can do) makes awk emit the original file
# unchanged, so `diff -u` writes an EMPTY patch. An empty patch applies at
# `patch -p1 -F0` with status 0. The build would be green and the behaviour
# would be gone — the one failure this whole diff-shaped discipline exists to
# make loud, walking straight past it. Earlier this was three greps into a
# `counts` file and an `if` whose body was `:`; it counted nothing and said
# nothing.
for marker in sessionListFactsOf 'const sessionListFactsCache' pairSupersessions sayTimestampLossOnce getSessionInfo; do
  if [[ "$(grep -c "$marker" "$work/rebuilt.js" || true)" -lt 1 ]]; then
    echo "anchor missed: '$marker' is not in the rebuild — the anchor moved; fix the script's anchors." >&2
    exit 1
  fi
done

diff -u --label a/dist/v1/acp-agent.js --label b/dist/v1/acp-agent.js \
  "$work/original.js" "$work/rebuilt.js" > "$work/raw.patch" || test $? -eq 1

mv "$work/raw.patch" "$out"
# The build applies with `patch -p1 -d <package>`; check exactly that, on a
# pristine copy, rather than a git repo path the diff was never addressed to.
# (`git apply --check` from the repo root was asked about a `dist/` file this
# tree does not have, so the script died on its own last line every run.)
mkdir -p "$work/check/dist/v1" && cp "$work/original.js" "$work/check/dist/v1/acp-agent.js"
(cd "$work/check" && patch -p1 -F0 --dry-run -d . < "$out" >/dev/null)
echo "$out regenerated (anchored splice, diff-computed hunks; $(grep -c '^+' "$out") additions)"
