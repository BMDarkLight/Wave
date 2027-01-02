#!/bin/bash
# Build without Apple credentials. Device packages require signing before installation.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
version=$(node -p "require('./package.json').version")
case "${1:-device}" in
  device) target=aarch64-apple-ios; platform=iOS; sdk=iphoneos ;;
  simulator) target=aarch64-apple-ios-sim; platform="iOS Simulator"; sdk=iphonesimulator ;;
  *) echo 'Expected device or simulator' >&2; exit 2 ;;
esac
export IPHONEOS_DEPLOYMENT_TARGET=15.0
export CARGO_TARGET_DIR="$root/src-tauri/target"
profile=${PROFILE:-release}
cargo_profile=$profile; if [[ $profile == debug ]]; then cargo_profile=dev; fi
npm run build
if [[ ! -f src-tauri/gen/apple/project.yml ]]; then
  npm run tauri -- ios init --ci --skip-targets-install
fi
cd src-tauri
cargo build --locked --lib --target "$target" --features tauri/custom-protocol --profile "$cargo_profile"
cd gen/apple
# Tauri's archive command requires a simulator runtime even for unsigned
# device builds. Link the cross-compiled library directly into its Xcode project.
python3 - <<'PY'
from pathlib import Path
spec=Path("project.yml").read_text()
before, marker, script = spec.partition("    preBuildScripts:")
assert marker and "Build Rust Code" in script and script.rstrip().endswith("libapp.a")
Path("unsigned.yml").write_text(before)
PY
xcodegen generate --spec unsigned.yml
/usr/libexec/PlistBuddy -c 'Merge ../../Info.ios.plist' Wave_iOS/Info.plist
# XcodeGen keeps the marketing version from the first project initialization.
plutil -replace CFBundleShortVersionString -string "$version" Wave_iOS/Info.plist
plutil -replace CFBundleVersion -string "$version" Wave_iOS/Info.plist
mkdir -p Externals/arm64/release
cp "$CARGO_TARGET_DIR/$target/$profile/libwave_lib.a" Externals/arm64/release/libapp.a
out="$CARGO_TARGET_DIR/$target/xcode"
xcodebuild -project Wave.xcodeproj -scheme Wave_iOS -configuration release \
  -sdk "$sdk" -destination "generic/platform=$platform" -derivedDataPath "$out" \
  CODE_SIGNING_ALLOWED=NO ARCHS=arm64 CONFIGURATION_BUILD_DIR="$out/products" build
app="$out/products/Wave.app"
test -x "$app/Wave"
test "$(plutil -extract CFBundleShortVersionString raw "$app/Info.plist")" = "$version"
test "$(plutil -extract UIBackgroundModes.0 raw "$app/Info.plist")" = audio
expected=IOS
if [[ $sdk == iphonesimulator ]]; then expected=IOSSIMULATOR; fi
xcrun vtool -show-build "$app/Wave" | grep -E "platform +$expected$"
mkdir -p "$root/build/ios"
if [[ $sdk == iphoneos ]]; then
  stage=$(mktemp -d)
  mkdir "$stage/Payload"
  mv "$app" "$stage/Payload/"
  ditto -c -k --keepParent "$stage/Payload" "$root/build/ios/Wave_${version}_ios_arm64_unsigned.ipa"
else
  codesign --force --sign - "$app"
  ditto -c -k --keepParent "$app" "$root/build/ios/Wave_${version}_ios_simulator_arm64.zip"
fi
