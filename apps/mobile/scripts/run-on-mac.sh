#!/usr/bin/env bash
# Builds Klickers for "My Mac (Designed for iPad)", checks what Nightcap's Swift move got wrong,
# and opens it as a window on this Mac. Run this, and try the change, before any TestFlight upload.
#
#   scripts/run-on-mac.sh            # Debug: JavaScript comes live from the dev server (start it first)
#   CONFIG=Release scripts/run-on-mac.sh   # the JavaScript bundled in, as TestFlight will ship it
#
# Needs: Xcode signed in to the team's Apple ID (Xcode > Settings > Accounts).
# Never opens a Simulator window: that hangs this Mac.
set -euo pipefail

CONFIG="${CONFIG:-Debug}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${TMPDIR:-/tmp}/klickers-mac"
MAC_ID="$(system_profiler SPHardwareDataType | awk -F': ' '/Provisioning UDID/ {print $2}')"

cd "$HERE"
if [ ! -d ios ]; then npx expo prebuild --platform ios; fi
(cd ios && pod install >/dev/null)

echo "Building $CONFIG for this Mac…"
(cd ios && xcodebuild -workspace Klickers.xcworkspace -scheme Klickers -configuration "$CONFIG" \
  -destination "platform=macOS,arch=arm64,id=$MAC_ID" \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  -derivedDataPath "$OUT/dd" build >"$OUT.log" 2>&1) || {
  grep -E "error:" "$OUT.log" | head -20
  echo "Build failed; full log: $OUT.log"
  exit 1
}

APP="$OUT/dd/Build/Products/$CONFIG-iphoneos/Klickers.app"

# Nightcap build 40: an empty entitlements file silently broke Apple sign-in and email links.
# Read them back from the signed app, not from the source file.
ENT="$(codesign -d --entitlements - --xml "$APP" 2>/dev/null)"
for need in com.apple.developer.applesignin com.apple.developer.associated-domains; do
  if ! grep -q "$need" <<<"$ENT"; then
    echo "The signed app is missing $need: fix ios entitlements (app.json) before uploading."
    exit 1
  fi
done
echo "Entitlements OK (Apple sign-in, associated domains)."

# A Mac runs an iPhone app from a wrapper bundle.
WRAP="$HERE/ios/build/mac/Klickers.app"
pkill -x Klickers || true
rm -rf "$WRAP"
mkdir -p "$WRAP/Wrapper"
cp -R "$APP" "$WRAP/Wrapper/"
ln -s Wrapper/Klickers.app "$WRAP/WrappedBundle"
open "$WRAP"
echo "Opened $WRAP"
