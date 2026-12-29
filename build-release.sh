#!/bin/bash
set -euo pipefail
ROOT=$HOME/workspace/projects/ourdrop-v67
SRC=$ROOT/OurDrop-Software-Project-67
REL=$ROOT/release
PAYLOAD=$REL/OurDrop-PC-v67
OUT=$HOME/workspace/your_files/ourdrop-v67
mkdir -p "$REL" "$OUT"
# QA round: rebuild web dist + APK first so every payload matches source
(cd "$SRC/ourdrop-app" && npm run build)
rm -f "$SRC/ourdrop-app/tsconfig.tsbuildinfo"
export JAVA_HOME="${JAVA_HOME:-$HOME/workspace/tools/jdk17}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/workspace/tools/android-sdk}"
export OURDROP_SIGN_DIR="${OURDROP_SIGN_DIR:-$HOME/workspace/projects/ourdrop-recovery/signing}"
bash "$SRC/ourdrop/android/build-manual.sh"
rm -f "$SRC/ourdrop/android/OurDrop.apk.idsig" # QA2-11 build output, not source
rm -rf "$SRC/ourdrop/android/build-manual" "$SRC/ourdrop/android/src-project/app/src/main/assets/web"
rm -rf "$PAYLOAD"
cp -r $HOME/workspace/projects/ourdrop-recovery/release/OurDrop-PC-v63 "$PAYLOAD"
APP=$PAYLOAD/resources/app
rm -rf "$APP/dist" "$APP/server" "$APP/electron" "$APP/build" "$APP/public" "$APP/node_modules"
cp -r "$SRC/ourdrop-app/dist" "$APP/dist"
cp -r "$SRC/ourdrop-app/server" "$APP/server"
cp -r "$SRC/ourdrop-app/electron" "$APP/electron"
cp -r "$SRC/ourdrop-app/build" "$APP/build"
cp -r "$SRC/ourdrop-app/public" "$APP/public"
cp "$SRC/ourdrop-app/package.json" "$APP/package.json"
# v67 discovery deps (original payload had no node_modules; mDNS silently failed)
mkdir -p "$APP/node_modules/@leichtgewicht"
for m in bonjour-service multicast-dns dns-packet fast-deep-equal thunky; do
  cp -r "$SRC/ourdrop-app/node_modules/$m" "$APP/node_modules/$m"
done
cp -r "$SRC/ourdrop-app/node_modules/@leichtgewicht/ip-codec" "$APP/node_modules/@leichtgewicht/ip-codec"
# version-stamp OurDrop.exe to 66 (icon + identity, same tool as before)
if [ -d "$SRC/tools/exe-edit/node_modules/resedit" ] || [ -d "$SRC/ourdrop-app/node_modules/resedit" ]; then
  (cd "$SRC/tools/exe-edit" && NODE_PATH="$SRC/ourdrop-app/node_modules" node make-ourdrop-exe.mjs "$PAYLOAD/OurDrop.exe" "$SRC/ourdrop-app/build/icon.ico" "$PAYLOAD/OurDrop67.exe" && mv "$PAYLOAD/OurDrop67.exe" "$PAYLOAD/OurDrop.exe") || echo "WARN exe stamp failed, keeping original exe"
else
  echo "WARN resedit not found, exe stamp stays old"
fi
# PC zip
rm -f "$OUT/OurDrop-PC-v67.zip"
(cd "$REL" && zip -qr "$OUT/OurDrop-PC-v67.zip" OurDrop-PC-v67)
# Setup via NSIS (temp nsi with linux icon path)
sed -e "s|Icon .*|Icon \"$SRC/ourdrop-app/build/icon.ico\"|" -e "s|UninstallIcon .*|UninstallIcon \"$SRC/ourdrop-app/build/icon.ico\"|" \
  "$SRC/ourdrop-app/installer/OurDrop.nsi" > "$REL/OurDrop-build.nsi"
grep -n "File /r\|PAYLOAD" "$REL/OurDrop-build.nsi" | head
NSISDIR=$HOME/workspace/tools/nsis-deb/root/usr/share/nsis $HOME/workspace/tools/nsis-deb/root/usr/bin/makensis -DPAYLOAD="$PAYLOAD" -DOUT="$OUT/OurDrop-Setup-v67.exe" "$REL/OurDrop-build.nsi" | tail -5
cp "$SRC/ourdrop/android/OurDrop.apk" "$OUT/OurDrop-v67.apk"
cp "$SRC/V67-NOTES.md" "$OUT/V67-NOTES.md"
# Source zip: no node_modules/dist/binaries/keystore/tsbuildinfo
rm -f "$OUT/OurDrop-Software-Project-67-source.zip" "$SRC/ourdrop-app/tsconfig.tsbuildinfo"
(cd "$ROOT" && zip -qr "$OUT/OurDrop-Software-Project-67-source.zip" OurDrop-Software-Project-67 \
  -x "*/node_modules/*" "*/dist/*" "*/build-manual/*" "*/assets/web/*" \
     "*.apk" "*.idsig" "*.exe" "*.jks" "*keystore*" "*/tsconfig.tsbuildinfo" "*NOTES.md" "*/.git/*")
ls -la "$OUT"
sha256sum "$OUT"/*
