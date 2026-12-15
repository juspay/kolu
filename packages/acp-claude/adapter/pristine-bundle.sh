# Sourced by the patch regenerate scripts under this directory.
#
# THE PIN'S PRISTINE COMPILED `dist/`, which is what every patch here is a diff
# against: any build found in the store already carries patches. The version
# comes out of the shim's lockfile — the one input the derivation itself reads —
# so version and bundle move together.
#
#     dist="$(pristine_dist "$adapter" "$work")"
#
# Prints the extracted `dist/` directory's path (each patch addresses its own
# files inside it, e.g. `v1/acp-agent.js`); says which version on stderr.
pristine_dist() {
  local adapter="$1" work="$2" version
  version="$(jq -r '.packages["node_modules/@agentclientprotocol/claude-agent-acp"].version' "$adapter/shim/package-lock.json")"
  if [[ -z "$version" || "$version" == "null" ]]; then
    echo "no pin found in adapter/shim/package-lock.json" >&2
    return 1
  fi
  curl -sfSL "https://registry.npmjs.org/@agentclientprotocol/claude-agent-acp/-/claude-agent-acp-$version.tgz" -o "$work/pkg.tgz"
  mkdir -p "$work/pkg"
  tar -xzf "$work/pkg.tgz" -C "$work/pkg" package/dist
  echo "source dist: pristine claude-agent-acp $version" >&2
  printf '%s\n' "$work/pkg/package/dist"
}
