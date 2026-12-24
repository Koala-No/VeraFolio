#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../web"

case "${1-}" in
  macos-check|ios-check|macos|ios) target=$1 ;;
  *) echo 'Usage: bash scripts/apple.sh macos-check|ios-check|macos|ios' >&2; exit 2 ;;
esac
[[ $(uname -s) == Darwin ]] || { echo 'Use a Mac with Xcode.' >&2; exit 1; }
version=$(node -p 'require("./package.json").version')
identifier=$(node -p 'require("./src-tauri/tauri.conf.json").identifier')
out="$PWD/src-tauri/target/apple-artifacts/$target"
mkdir -p "$out"

check_app() {
  local directory=$1 plist=$1/Info.plist
  [[ $(plutil -extract CFBundleIdentifier raw "$plist") == "$identifier" ]]
  [[ $(plutil -extract CFBundleShortVersionString raw "$plist") == "$version" ]]
  local binary
  binary=$(plutil -extract CFBundleExecutable raw "$plist")
  if [[ $target == macos* ]]; then
    lipo "$directory/MacOS/$binary" -verify_arch arm64 x86_64
  else
    [[ $(plutil -extract CFBundleSupportedPlatforms.0 raw "$plist") == "$2" ]]
    lipo "$directory/$binary" -verify_arch arm64
  fi
}

case "$target" in
  macos*)
    rustup target add aarch64-apple-darwin x86_64-apple-darwin
    build=(pnpm exec tauri build --ci --target universal-apple-darwin --bundles app,dmg)
    if [[ $target == macos-check ]]; then
      build+=(--no-sign)
      artifact="VeraFolio_${version}_universal-unsigned.dmg"
    else
      : "${APPLE_SIGNING_IDENTITY:?}" "${APPLE_API_KEY:?}" "${APPLE_API_ISSUER:?}" "${APPLE_API_KEY_PATH:?}"
      artifact="VeraFolio_${version}_universal.dmg"
    fi
    "${build[@]}"
    bundle=src-tauri/target/universal-apple-darwin/release/bundle
    app="$bundle/macos/VeraFolio.app"
    check_app "$app/Contents"
    dmg=("$bundle"/dmg/VeraFolio_"$version"_*.dmg)
    [[ ${#dmg[@]} == 1 && -f ${dmg[0]} ]]
    hdiutil verify "${dmg[0]}"
    if [[ $target == macos ]]; then
      codesign --verify --deep --strict "$app"
      codesign --verify --strict "${dmg[0]}"
      # Tauri notarizes the app. Seal the disk image delivered to the updater as well.
      xcrun notarytool submit "${dmg[0]}" --key "$APPLE_API_KEY_PATH" \
        --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER" --wait
      xcrun stapler staple "${dmg[0]}"
      xcrun stapler validate "${dmg[0]}"
      /usr/sbin/spctl -a -t open -vvv --context context:primary-signature "${dmg[0]}"
    fi
    cp "${dmg[0]}" "$out/$artifact"
    ;;
  ios*)
    if [[ $target == ios ]]; then
      : "${APPLE_DEVELOPMENT_TEAM:?}" "${APPLE_BUILD_NUMBER:?}"
      [[ $APPLE_BUILD_NUMBER =~ ^[1-9][0-9]{0,3}$ ]] || { echo 'Use a build number from 1 to 9999.' >&2; exit 2; }
    fi
    rustup target add aarch64-apple-ios aarch64-apple-ios-sim
    project=src-tauri/gen/apple
    if [[ ! -d $project ]]; then
      pnpm exec tauri ios init --ci --skip-targets-install
    fi
    pnpm exec tauri icon src-tauri/icons/verafolio.svg -o src-tauri/target/apple-icons
    icons="$project/Assets.xcassets/AppIcon.appiconset"
    test -f "$icons/Contents.json"
    cp src-tauri/target/apple-icons/ios/*.png "$icons/"
    if [[ $target == ios-check ]]; then
      pnpm exec tauri ios build --ci --target aarch64-sim --no-sign
      app=("$project"/build/arm64-sim/*.app)
      [[ ${#app[@]} == 1 && -d ${app[0]} ]]
      check_app "${app[0]}" iPhoneSimulator
      artifact="VeraFolio_${version}_ios-simulator-arm64-unsigned.app.zip"
      ditto -c -k --keepParent "${app[0]}" "$out/$artifact"
      if [[ ${GITHUB_ACTIONS-} == true ]]; then
        device=$(xcrun simctl list devices available --json | node -e '
          const devices = JSON.parse(require("fs").readFileSync(0)).devices
          const phone = Object.values(devices).flat().find(d => d.name.startsWith("iPhone") && d.state === "Shutdown")
          if (!phone) throw Error("No available iPhone Simulator")
          process.stdout.write(phone.udid)')
        trap 'xcrun simctl shutdown "$device"' EXIT
        xcrun simctl bootstatus "$device" -b
        xcrun simctl install "$device" "${app[0]}"
        launched=$(xcrun simctl launch "$device" "$identifier")
        sleep 8
        kill -0 "${launched##* }"
        xcrun simctl io "$device" screenshot "$out/ios-launch.png"
      fi
    else
      pnpm exec tauri ios build --ci --target aarch64 --export-method app-store-connect \
        --config "{\"bundle\":{\"iOS\":{\"bundleVersion\":\"$APPLE_BUILD_NUMBER\"}}}"
      ipa=("$project"/build/arm64/*.ipa)
      [[ ${#ipa[@]} == 1 && -f ${ipa[0]} ]]
      scratch=$(mktemp -d)
      trap 'rm -rf -- "$scratch"' EXIT
      ditto -x -k "${ipa[0]}" "$scratch"
      app=("$scratch"/Payload/*.app)
      [[ ${#app[@]} == 1 ]]
      check_app "${app[0]}" iPhoneOS
      [[ $(plutil -extract CFBundleVersion raw "${app[0]}/Info.plist") == "$APPLE_BUILD_NUMBER" ]]
      codesign --verify --deep --strict "${app[0]}"
      artifact="VeraFolio_${version}_ios-${APPLE_BUILD_NUMBER}.ipa"
      cp "${ipa[0]}" "$out/$artifact"
    fi
    ;;
esac
cd "$out"
shasum -a 256 "$artifact" | tee "$artifact.sha256"
