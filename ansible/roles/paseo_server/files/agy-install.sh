#!/bin/bash
# Installs or updates the official Google Antigravity CLI (/usr/local/bin/agy) with SHA-512 verification.
set -euo pipefail

MANIFEST_URL="https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json"
TARGET="${1:-/usr/local/bin/agy}"

manifest="$(curl -fsSL --retry 3 "$MANIFEST_URL")"
version="$(printf '%s' "$manifest" | jq -r '.version // empty')"
url="$(printf '%s' "$manifest" | jq -r '.url // empty')"
sha512="$(printf '%s' "$manifest" | jq -r '.sha512 // empty')"

[ -n "$version" ] && [ -n "$url" ] && [ -n "$sha512" ] || {
  echo "agy-install: malformed manifest from $MANIFEST_URL" >&2
  exit 1
}

if [ -x "$TARGET" ]; then
  current="$("$TARGET" --version 2>/dev/null | head -n1 | tr -d '[:space:]' || true)"
  if [ "$current" = "$version" ]; then
    exit 0
  fi
fi

tmp="$(mktemp -d)"
staged="${TARGET}.tmp.$$"
trap 'rm -rf "$tmp" "$staged"' EXIT

curl -fsSL --retry 3 -o "$tmp/agy.tar.gz" "$url"
echo "${sha512}  ${tmp}/agy.tar.gz" | sha512sum -c --quiet -
tar -xzf "$tmp/agy.tar.gz" -C "$tmp" antigravity
install -m 0755 -o root -g root "$tmp/antigravity" "$staged"
mv -f "$staged" "$TARGET"
echo "UPDATED $version"
