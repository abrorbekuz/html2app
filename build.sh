#!/bin/sh
# Needs Go 1.21+. Run after upgrade.js, so packager.js, release.js and public/ are here.
set -e
for t in windows/amd64 darwin/amd64 darwin/arm64 linux/amd64; do
  os=${t%/*}; arch=${t#*/}; ext=; [ $os = windows ] && ext=.exe
  CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags="-s -w" -o dist/html2apk-$os-$arch$ext .
done
