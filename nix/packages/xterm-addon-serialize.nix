# xterm.js's screen-saving addon, `@xterm/addon-serialize`, BUILT from the
# npins `xterm-addon-serialize` pin: a commit of a fork of xterm.js holding
# upstream master plus the patch that teaches the addon's string serializer to
# write OSC 8 hyperlinks (and a scroll-region cursor fix beside it).
#
# kaval's mirror is serialized by this addon for every redraw, and the released
# addon drops a hyperlink: it writes the link's cells as underlined text. Until
# upstream's addon writes OSC 8, kolu carries the patched source and builds it
# here. It goes when an `@xterm/addon-serialize` release writes OSC 8 links:
# the pin, this file and the graft are then replaced by an npm range.
#
# It is a BUILD, not a source graft, because what a consumer loads is the
# bundle the addon's `package.json` names (`lib/addon-serialize.js` for
# `require`, `lib/addon-serialize.mjs` for `import`), and the addon's source
# imports xterm.js's own `common/*` and `browser/*` through path aliases nothing
# outside the repository resolves. So this runs upstream's own three steps for
# the addon: the TypeScript build that fills `out/`, webpack for the UMD bundle,
# and the esbuild script for the ES module bundle. No tests, no lint.
#
# Dependencies come from xterm.js's own `package-lock.json` at the pinned
# commit, through one fixed-hash fetch; nothing is fetched while building, and
# no install script runs (the lock's native and browser-downloading packages
# are only needed for upstream's tests and demo).
#
# THE MANIFEST STAYS AS UPSTREAM WROTE IT, minus `devDependencies` and
# `scripts`: they are the build, spent here (see nix/packages/corvu-next.nix,
# which makes the same cut for the same reason).
#
# The output keeps the source layout (`$out/addons/addon-serialize`), so the
# member's subdirectory names the same place in the pin and in this build.
{ stdenv, nodejs, fetchNpmDeps, npmHooks, jq, src }:
stdenv.mkDerivation (finalAttrs: {
  pname = "xterm-addon-serialize";
  version = "0-unstable-${builtins.substring 0 8 src.revision}";
  inherit src;

  npmDeps = fetchNpmDeps {
    name = "${finalAttrs.pname}-${finalAttrs.version}-npm-deps";
    inherit src;
    hash = "sha256-D7FkoT+BGGiCKa5WvQYF8g6JC4HPPN4GUBKEy9RnSlY=";
  };
  npmFlags = [ "--ignore-scripts" ];

  nativeBuildInputs = [ nodejs npmHooks.npmConfigHook jq ];

  buildPhase = ''
    runHook preBuild
    npm run build
    (cd addons/addon-serialize && ../../node_modules/.bin/webpack)
    node bin/esbuild.mjs --prod --addon=serialize
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    from=addons/addon-serialize
    to="$out/addons/addon-serialize"
    for file in $(jq -r '.main, .module, .types' "$from/package.json"); do
      test -f "$from/$file"
    done
    mkdir -p "$to/typings"
    cp -r "$from/lib" "$to/lib"
    cp "$from/typings/addon-serialize.d.ts" "$to/typings/"
    cp LICENSE "$to/LICENSE"
    jq 'del(.devDependencies, .scripts)' "$from/package.json" > "$to/package.json"
    runHook postInstall
  '';

  dontFixup = true;
})
