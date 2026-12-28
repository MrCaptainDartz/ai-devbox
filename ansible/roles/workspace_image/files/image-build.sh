#!/bin/bash
# Builds the sandbox OCI image with buildah and loads it into msb (usage: image-build <auto|always|never> <tag> <src> <state>).
set -euo pipefail

MODE="${1:-auto}"
TAG="${2:-devbox/workspace:1}"
SRC="${3:-/var/lib/devbox/images/workspace/src}"
STATE="${4:-/var/lib/devbox/images/workspace}"
SANDBOX_USER="${SANDBOX_USER:-devbox}"
INSTALL_PI="${INSTALL_PI:-1}"
INSTALL_AGY="${INSTALL_AGY:-0}"
INSTALL_VIBE="${INSTALL_VIBE:-0}"
MSB="${MSB:-/opt/microsandbox/bin/msb}"
MSB_LIBKRUNFW="${MSB_LIBKRUNFW:-/opt/microsandbox/lib/libkrunfw-linux-x86_64.so}"
MANIFEST="${STATE}/manifest.json"
TAR="${STATE}/workspace.tar"
LOCK_FILE="${STATE}/.build.lock"

say() { printf 'image-build: %s\n' "$*" >&2; }

mkdir -p "$STATE"
exec 9>"$LOCK_FILE"
flock 9

resolved=""
excl=""
cleanup() {
  rm -f "$TAR" "${MANIFEST}.tmp" "${excl:-}"
  [ -n "$resolved" ] && buildah rm "$resolved" >/dev/null 2>&1 || true
}
trap cleanup EXIT

MSB_HOME="$(getent passwd "$SANDBOX_USER" | cut -d: -f6)/.microsandbox"
MATERIALIZE="layered"
[ "$(stat -f -c %T "$MSB_HOME" 2>/dev/null || true)" = "xfs" ] && MATERIALIZE="flat"
key="$(cd "$SRC" && { sha256sum Dockerfile settings.json devbox-warmup.sh verify-tools.sh devbox_vibe_keyring.py; printf 'INSTALL_PI=%s\nINSTALL_AGY=%s\nINSTALL_VIBE=%s\nMATERIALIZE=%s\n' "$INSTALL_PI" "$INSTALL_AGY" "$INSTALL_VIBE" "$MATERIALIZE"; } | sha256sum | awk '{print $1}')"

image_loaded() {
  sudo -u "$SANDBOX_USER" -H env MSB_LIBKRUNFW_PATH="$MSB_LIBKRUNFW" \
    "$MSB" image inspect "$TAG" >/dev/null 2>&1 \
    || sudo -u "$SANDBOX_USER" -H "$MSB" image inspect "$TAG" >/dev/null 2>&1
}

loaded_key=""
[ -r "$MANIFEST" ] && loaded_key="$(jq -r '.key // empty' "$MANIFEST" 2>/dev/null || true)"

case "$MODE" in
  never)
    image_loaded || { say "$TAG is not loaded and the mode is 'never'"; exit 3; }
    say "$TAG is present; nothing to build (mode never)"
    exit 0
    ;;
  auto|always) ;;
  *) say "unknown mode: $MODE"; exit 2 ;;
esac

if [ "$MODE" = auto ] && [ "$loaded_key" = "$key" ] && image_loaded; then
  say "inputs unchanged (${key:0:12}); reusing the loaded image"
  exit 0
fi

say "building $TAG (inputs ${key:0:12})"
cd "$SRC"
build_args=(--build-arg "INSTALL_PI=${INSTALL_PI}" --build-arg "INSTALL_AGY=${INSTALL_AGY}" --build-arg "INSTALL_VIBE=${INSTALL_VIBE}")
[ "$MODE" = always ] && build_args+=(--pull=newer --no-cache)
buildah bud --network host --format oci "${build_args[@]}" -t "$TAG" . >&2
rm -f "$TAR"
buildah push "$TAG" "oci-archive:${TAR}" >/dev/null
chmod 0644 "$TAR"

say "loading into microsandbox"
sudo -u "$SANDBOX_USER" -H env MSB_LIBKRUNFW_PATH="$MSB_LIBKRUNFW" "$MSB" image load -i "$TAR" -t "$TAG" --materialize "$MATERIALIZE" >&2
# Prune replaced layers and flat artifacts (msb >= 0.8.7), keeping $TAG.
excl="$(mktemp)"
chmod 0644 "$excl"
printf '%s\n' "$TAG" > "$excl"
sudo -u "$SANDBOX_USER" -H env MSB_LIBKRUNFW_PATH="$MSB_LIBKRUNFW" "$MSB" image prune --yes --exclude-from "$excl" >/dev/null 2>&1 || true
rm -f "$excl"; excl=""
# Read full output before parsing (msb aborts with SIGABRT on a closed stdout pipe).
inspect_out="$(sudo -u "$SANDBOX_USER" -H env MSB_LIBKRUNFW_PATH="$MSB_LIBKRUNFW" "$MSB" image inspect "$TAG" 2>/dev/null || true)"
digest="$(printf '%s\n' "$inspect_out" | awk '$1 == "Digest:" { d = $2 } END { print d }')"
[ -n "$digest" ] || { say "loaded, but msb reports no digest"; exit 3; }

mkdir -p "$STATE"
printf '{}\n' > "${STATE}/resolved.json"
resolved="$(buildah from "$TAG" 2>/dev/null || true)"
if [ -n "$resolved" ]; then
  buildah run --network none "$resolved" -- /usr/local/bin/verify-tools --json 2>/dev/null \
    > "${STATE}/resolved.json" || printf '{}\n' > "${STATE}/resolved.json"
  buildah rm "$resolved" >/dev/null 2>&1 || true
  resolved=""
fi
# All jq options must precede the filter expression.
jq -n --arg key "$key" --arg tag "$TAG" --arg digest "$digest" \
      --arg built "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg mode "$MODE" \
      --rawfile resolved "${STATE}/resolved.json" \
      '{key: $key, tag: $tag, digest: $digest, built: $built, mode: $mode,
        resolved: ($resolved | try fromjson catch {})}' > "${MANIFEST}.tmp"
mv -f "${MANIFEST}.tmp" "$MANIFEST"

rm -f "$TAR"
buildah rmi --prune >/dev/null 2>&1 || true
say "$TAG ready (${digest})"
