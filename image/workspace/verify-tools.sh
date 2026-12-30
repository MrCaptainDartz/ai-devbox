#!/bin/bash
# Verifies all workspace toolchain binaries at build time and inside live sandboxes (--json supported).
set -uo pipefail

declare -A results=()
rc=0

check() {
  local name="$1"; shift
  local out
  if out="$("$@" 2>&1)"; then
    results["$name"]="${out%%$'\n'*}"
  else
    results["$name"]="FAILED"
    rc=1
  fi
}

check git        git --version
check git-lfs    git lfs version
check ssh        ssh -V
check node       node --version
check npm        npm --version
if [ ! -f /etc/devbox-agents ] || grep -qx pi /etc/devbox-agents; then
  check pi         pi --version
fi
if [ -f /etc/devbox-agents ] && grep -qx antigravity /etc/devbox-agents; then
  check agy        agy --version
fi
if [ -f /etc/devbox-agents ] && grep -qx mistral-vibe /etc/devbox-agents; then
  check vibe       vibe --version
  check vibe-acp   vibe-acp --version
fi
check python3    python3 --version
check uv         uv --version
check sqlite3    sqlite3 --version
check zip        command -v zip
check tree       tree --version
check pdftotext  pdftotext -v
check chromium   chromium --version
check xvfb       command -v Xvfb
check ansible-lint ansible-lint --version
check tofu       tofu version
check tflint     tflint --version
check trivy      trivy --version
check sops       sops --version
check gitleaks   gitleaks version
check ast-grep   sg --version
check docker     docker --version
check fd         fd --version
check jq         jq --version
check ping       ping -V
check ip         ip -Version
check traceroute traceroute --version
check dig        dig -v
check nc         command -v nc
check tcpdump    tcpdump --version
check lsof       lsof -v
check wget       wget --version
check rsync      rsync --version

if [ "${1:-}" = "--json" ]; then
  for name in "${!results[@]}"; do
    printf '%s\t%s\n' "$name" "${results[$name]}"
  done | jq -R -s 'split("\n") | map(select(length > 0) | split("\t") | {(.[0]): (.[1:] | join("\t"))}) | add'
else
  for name in $(printf '%s\n' "${!results[@]}" | sort); do
    if [ "${results[$name]}" = FAILED ]; then
      printf '  FAILED  %-24s\n' "$name" >&2
    else
      printf '  ok      %-24s %s\n' "$name" "${results[$name]}"
    fi
  done
fi

exit "$rc"
