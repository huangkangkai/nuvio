#!/bin/bash
# One-shot APK build: frontend -> android assets -> gradle assembleRelease.
# Requires: JDK 17+, Android SDK (platform 34, build-tools 34.0.0), Gradle 8.7+, Node 22.
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"

if [ -z "$ANDROID_HOME" ] && [ ! -f "$ROOT/android/local.properties" ]; then
  echo "Set ANDROID_HOME or create android/local.properties with sdk.dir=..." >&2
  exit 1
fi

cd "$ROOT/webapp"
if [ ! -d node_modules ]; then npm ci; fi
./node_modules/.bin/vite build --base=./ --outDir "$ROOT/android/app/src/main/assets" --emptyOutDir

cd "$ROOT/android"
if command -v gradle > /dev/null 2>&1; then
  gradle assembleRelease --no-daemon --console=plain
else
  echo "gradle not found in PATH; install Gradle 8.7+ or use the wrapper." >&2
  exit 1
fi

echo "APK: $ROOT/android/app/build/outputs/apk/release/app-release.apk"
