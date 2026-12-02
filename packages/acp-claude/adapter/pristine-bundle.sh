# Sourced by the patch regenerate scripts under this directory.
#
# THE PIN'S PRISTINE COMPILED BUNDLE, which is what every patch here is a diff
# against: any build found in the store already carries patches. The version
# comes out of the shim's lockfile — the one input the derivation itself reads —
# so version and bundle move together.
#
#     bundle="$(pristine_bundle "$adapter" "$work")"
#
# Prints the extracted `dist/acp-agent.js`'s path; says which version on stderr.
pristine_bundle() {
  local adapter="$1" work="$2" version
  version="$(jq -r '.packages["node_modules/@agentclientprotocol/claude-agent-acp"].version' "$adapter/shim/package-lock.json")"
  if [[ -z "$version" || "$version" == "null" ]]; then
    echo "no pin found in adapter/shim/package-lock.json" >&2
    return 1
  fi
  curl -sfSL "https://registry.npmjs.org/@agentclientprotocol/claude-agent-acp/-/claude-agent-acp-$version.tgz" -o "$work/pkg.tgz"
  mkdir -p "$work/pkg"
  tar -xzf "$work/pkg.tgz" -C "$work/pkg" package/dist/acp-agent.js
  echo "source bundle: pristine claude-agent-acp $version" >&2
  printf '%s\n' "$work/pkg/package/dist/acp-agent.js"
}
