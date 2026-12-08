#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

signing_dir=$(mktemp -d "${RUNNER_TEMP}/study-signing.XXXXXX")
mount_path="$signing_dir/disk"
mounted=false
cleanup() {
  rm -f "$signing_dir/AuthKey.p8" "$signing_dir/notary-result.json"
  if [[ "$mounted" == true ]]; then
    hdiutil detach "$mount_path" >/dev/null || true
  fi
  rmdir "$mount_path" "$signing_dir" 2>/dev/null || true
}
trap cleanup EXIT

notarize=false
if [[ -n "${APPLE_CERTIFICATE:-}${APPLE_CERTIFICATE_PASSWORD:-}${APPLE_API_KEY:-}${APPLE_API_ISSUER:-}${APPLE_API_PRIVATE_KEY:-}" ]]; then
  : "${APPLE_CERTIFICATE:?Set the APPLE_CERTIFICATE Actions secret}"
  : "${APPLE_CERTIFICATE_PASSWORD:?Set the APPLE_CERTIFICATE_PASSWORD Actions secret}"
  : "${APPLE_API_KEY:?Set the APPLE_API_KEY Actions secret}"
  : "${APPLE_API_ISSUER:?Set the APPLE_API_ISSUER Actions secret}"
  : "${APPLE_API_PRIVATE_KEY:?Set the APPLE_API_PRIVATE_KEY Actions secret}"
  export APPLE_API_KEY_PATH="$signing_dir/AuthKey.p8"
  (umask 077; printf '%s\n' "$APPLE_API_PRIVATE_KEY" >"$APPLE_API_KEY_PATH")
  notarize=true
  asset_name=study-app-macos.dmg
else
  # Tauri treats empty certificate variables as a configured certificate.
  unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_API_KEY APPLE_API_ISSUER
  export APPLE_SIGNING_IDENTITY=-
  asset_name=study-app-macos-adhoc.dmg
  echo '::warning::No Apple release credentials. The Apple Silicon DMG is ad-hoc signed and requires user approval on first launch.'
fi
unset APPLE_API_PRIVATE_KEY

npx --yes --package="@tauri-apps/cli@$TAURI_CLI_VERSION" -- tauri build \
  --ci --bundles app,dmg -- --locked

set -- target/release/bundle/dmg/*.dmg
if [[ $# -ne 1 || ! -s "$1" ]]; then
  echo "Expected exactly one nonempty macOS DMG, found $#" >&2
  exit 1
fi
dmg="$1"

if [[ "$notarize" == true ]]; then
  # Tauri notarizes the inner app. Submit and staple the outer download as well.
  xcrun notarytool submit "$dmg" --key "$APPLE_API_KEY_PATH" \
    --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER" --wait \
    --output-format json >"$signing_dir/notary-result.json"
  if [[ $(plutil -extract status raw -o - "$signing_dir/notary-result.json") != Accepted ]]; then
    cat "$signing_dir/notary-result.json" >&2
    exit 1
  fi
  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"
fi

hdiutil verify "$dmg"
mkdir "$mount_path"
hdiutil attach -nobrowse -readonly -mountpoint "$mount_path" "$dmg"
mounted=true
set -- "$mount_path"/*.app
if [[ $# -ne 1 ]]; then
  echo "Expected exactly one macOS application in the DMG, found $#" >&2
  exit 1
fi
app="$1"
executable=$(plutil -extract CFBundleExecutable raw -o - "$app/Contents/Info.plist")
lipo "$app/Contents/MacOS/$executable" -verify_arch arm64
codesign --verify --deep --strict --verbose=2 "$app"
if [[ "$notarize" == true ]]; then
  metadata=$(codesign --display --verbose=4 "$app" 2>&1)
  grep -q '^Authority=Developer ID Application:' <<<"$metadata"
  xcrun stapler validate "$app"
  syspolicy_check distribution "$app"
fi

mkdir -p release
cp "$dmg" "release/$asset_name"
