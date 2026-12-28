#!/bin/bash
# Installs or updates Mistral Vibe CLI (vibe + vibe-acp) via uv into shared /opt paths readable by paseo.
set -euo pipefail

UV_BIN="${UV_BIN:-/usr/local/bin/uv}"
TOOL_DIR="/opt/vibe-tools"
PYTHON_DIR="/opt/vibe-python"
BIN_DIR="/usr/local/bin"
CACHE_DIR="/var/cache/vibe-uv"

[ -x "$UV_BIN" ] || { echo "vibe-install: $UV_BIN not found" >&2; exit 1; }
install -d -m 0755 -o root -g root "$TOOL_DIR" "$PYTHON_DIR"
install -d -m 0700 -o root -g root "$CACHE_DIR"

before=""
[ -x "${BIN_DIR}/vibe-acp" ] && before="$(PYTHONDONTWRITEBYTECODE=1 "${BIN_DIR}/vibe-acp" --version 2>/dev/null | head -n1 || true)"

UV_TOOL_DIR="$TOOL_DIR" UV_TOOL_BIN_DIR="$BIN_DIR" UV_PYTHON_INSTALL_DIR="$PYTHON_DIR" UV_CACHE_DIR="$CACHE_DIR" \
  "$UV_BIN" tool install --python 3.14 --compile-bytecode --upgrade --quiet mistral-vibe

after="$(PYTHONDONTWRITEBYTECODE=1 "${BIN_DIR}/vibe-acp" --version 2>/dev/null | head -n1 || true)"
if [ "$before" != "$after" ] || [ -z "$before" ]; then
  chmod -R a+rX "$TOOL_DIR" "$PYTHON_DIR"
  chmod 0755 "${BIN_DIR}/vibe" "${BIN_DIR}/vibe-acp" "${BIN_DIR}/vibe-app-server"
  UV_CACHE_DIR="$CACHE_DIR" "$UV_BIN" cache clean >/dev/null 2>&1 || true
  echo "UPDATED ${after:-unknown}"
else
  echo "OK ${after}"
fi
