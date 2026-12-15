#!/usr/bin/env bash
set -euo pipefail

# Rebuild ../patches/background-tasks-visible.patch from ./source.diff.
#
# The change is written against the adapter's own TypeScript, with its tests,
# in upstream's tree (`source.diff`, which is also what can be offered
# upstream). The patch kolu applies is what that change compiles to: `diff -u`
# of the pin's pristine npm `dist/` against a build of the pin's tag with the
# change applied, over the runtime files the change touches.
#
# THAT IS ONLY TRUE IF THE TAG BUILDS TO THE PUBLISHED BUNDLE, so it is checked
# first: the tag is built without the change and every file the change will
# touch must equal the npm tarball's byte for byte. A difference stops the
# script — a patch taken against a build that is not the published one would
# carry that difference too.
#
#     nix develop -c bash packages/acp-claude/adapter/background-tasks/regenerate.sh
#
# Needs git, node and npm (the dev shell has them) and the network (the tag and
# npm's registry).

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
adapter="$here/.."
out="$adapter/patches/background-tasks-visible.patch"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

for tool in git node npm jq; do
  command -v "$tool" >/dev/null || { echo "$tool is not on PATH; run this inside nix develop" >&2; exit 1; }
done

# shellcheck source=../pristine-bundle.sh
source "$adapter/pristine-bundle.sh"
pristine="$(pristine_dist "$adapter" "$work")"
version="$(jq -r '.packages["node_modules/@agentclientprotocol/claude-agent-acp"].version' "$adapter/shim/package-lock.json")"

src="$work/src"
git -c advice.detachedHead=false clone --quiet --depth 1 --branch "v$version" \
  https://github.com/agentclientprotocol/claude-agent-acp.git "$src"
cd "$src"
npm ci --ignore-scripts --no-audit --no-fund >/dev/null
git apply --check "$here/source.diff"

# The runtime files the change touches: every `src/` file of the diff outside
# the tests, as its compiled `.js`. `new` are the ones the change adds.
modified=()
new=()
while read -r status file; do
  case "$file" in
    src/tests/*) continue ;;
    src/*.ts) ;;
    *) continue ;;
  esac
  js="${file#src/}"
  js="${js%.ts}.js"
  if [[ "$status" == "A" ]]; then new+=("$js"); else modified+=("$js"); fi
done < <(awk '/^diff --git /{f=$4; sub("^b/", "", f); kind[f]="M"} /^new file mode/{kind[f]="A"} END{for (f in kind) print kind[f], f}' "$here/source.diff" | sort -k2)
if [[ ${#modified[@]} -eq 0 && ${#new[@]} -eq 0 ]]; then
  echo "source.diff touches no runtime file under src/" >&2
  exit 1
fi

# THE TAG BUILDS TO THE PUBLISHED BUNDLE, for every file the change modifies.
npm run build >/dev/null
for js in "${modified[@]}"; do
  if ! cmp -s "dist/$js" "$pristine/$js"; then
    echo "the build of v$version differs from the npm tarball in dist/$js — the patch cannot be taken from a build; write it against the tarball instead." >&2
    exit 1
  fi
done

git apply "$here/source.diff"
rm -rf dist
npm run build >/dev/null

{
  for js in "${modified[@]}"; do
    diff -u --label "a/dist/$js" --label "b/dist/$js" "$pristine/$js" "dist/$js" || test $? -eq 1
  done
  for js in "${new[@]}"; do
    diff -u --label /dev/null --label "b/dist/$js" /dev/null "dist/$js" || test $? -eq 1
  done
} > "$work/raw.patch"

if [[ ! -s "$work/raw.patch" ]]; then
  echo "the change compiled to no difference — source.diff did not apply as meant" >&2
  exit 1
fi
mv "$work/raw.patch" "$out"

# Applied exactly as the build applies it, to a pristine copy.
mkdir -p "$work/check"
cp -r "$pristine" "$work/check/dist"
(cd "$work/check" && patch -p1 -F0 --dry-run < "$out" >/dev/null)
echo "$out regenerated from source.diff against claude-agent-acp $version ($(grep -c '^+' "$out") additions)"
