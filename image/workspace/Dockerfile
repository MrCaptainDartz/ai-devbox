# Sandbox OCI image (rolling latest toolchain; refreshed nightly via buildah --pull=newer --no-cache).

ARG BASE=debian:bookworm-slim
FROM ${BASE}

ENV DEBIAN_FRONTEND=noninteractive

# Base system and Docker daemon (per-workspace storage via msb --mount-owned).
RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends \
      bash ca-certificates coreutils curl fd-find file git git-lfs gnupg iputils-ping jq less libcap2-bin \
      iproute2 traceroute bind9-dnsutils netcat-openbsd tcpdump lsof wget rsync \
      openssh-client procps python3 python3-venv python3-pip \
      ripgrep unzip nano xz-utils build-essential make \
      docker.io containerd iptables \
 && apt-get clean \
 && rm -rf /var/lib/apt/lists/* \
 && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
 && setcap -r /usr/bin/ping \
 && git lfs install --system --skip-repo \
 && mkdir -p /root/.ssh /workspace \
 && chmod 700 /root/.ssh

# Latest Node 24 LTS (checksum-verified from official SHASUMS256.txt) and latest ast-grep.
RUN set -eu; mkdir -p /tmp/node; cd /tmp/node; \
    curl -fsSL -o SHASUMS256.txt "https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt"; \
    grep "linux-x64\.tar\.xz\$" SHASUMS256.txt > node.sum; \
    node_archive="$(awk '{print $2}' node.sum)"; \
    curl -fsSL -o "$node_archive" "https://nodejs.org/dist/latest-v24.x/${node_archive}"; \
    sha256sum -c --quiet node.sum; \
    tar -xJf "$node_archive" -C /usr/local --strip-components=1 --exclude CHANGELOG.md --exclude LICENSE; \
    cd /; rm -rf /tmp/node; \
    npm config set fund false --global; \
    npm config set update-notifier false --global; \
    npm install --global --no-audit --no-fund "@ast-grep/cli@latest"; \
    npm cache clean --force

# Latest verification & IaC toolchain (resolved from GitHub releases/latest + official checksums).
RUN set -eu; cd /tmp; \
    gh_ver() { curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$1/releases/latest" | sed 's|.*/v||'; }; \
    fetch_gh() { \
      repo="$1"; asset_tpl="$2"; sums_tpl="$3"; out="$4"; \
      v="$(gh_ver "$repo")"; \
      asset="$(printf '%s' "$asset_tpl" | sed "s|%s|$v|g")"; \
      sums="$(printf '%s' "$sums_tpl" | sed "s|%s|$v|g")"; \
      base="https://github.com/${repo}/releases/download/v${v}"; \
      sha="$(curl -fsSL --retry 3 "${base}/${sums}" | grep -E "  (\./)?${asset}\$" | head -n1 | awk '{print $1}')"; \
      [ -n "$sha" ] || { echo "missing checksum for ${repo} ${asset}" >&2; exit 1; }; \
      curl -fsSL --retry 3 -o "$out" "${base}/${asset}"; \
      echo "${sha}  ${out}" | sha256sum -c --quiet -; \
    }; \
    fetch_gh "opentofu/opentofu"         "tofu_%s_linux_amd64.tar.gz"      "tofu_%s_SHA256SUMS"        tofu.tar.gz; \
      tar -xzf tofu.tar.gz -C /usr/local/bin tofu; \
    fetch_gh "terraform-linters/tflint"  "tflint_linux_amd64.zip"          "checksums.txt"             tflint.zip; \
      unzip -q -o tflint.zip -d /usr/local/bin tflint; \
    fetch_gh "aquasecurity/trivy"        "trivy_%s_Linux-64bit.tar.gz"     "trivy_%s_checksums.txt"    trivy.tar.gz; \
      tar -xzf trivy.tar.gz -C /usr/local/bin trivy; \
    fetch_gh "gitleaks/gitleaks"         "gitleaks_%s_linux_x64.tar.gz"    "gitleaks_%s_checksums.txt" gitleaks.tar.gz; \
      tar -xzf gitleaks.tar.gz -C /usr/local/bin gitleaks; \
    fetch_gh "getsops/sops"              "sops-v%s.linux.amd64"            "sops-v%s.checksums.txt"    /usr/local/bin/sops; \
    chmod 0755 /usr/local/bin/tofu /usr/local/bin/tflint /usr/local/bin/trivy /usr/local/bin/gitleaks /usr/local/bin/sops; \
    rm -f tofu.tar.gz tflint.zip trivy.tar.gz gitleaks.tar.gz; \
    python3 -m venv /opt/ansible-lint; \
    /opt/ansible-lint/bin/pip install --quiet --no-cache-dir ansible-lint; \
    ln -sf /opt/ansible-lint/bin/ansible-lint /usr/local/bin/ansible-lint; \
    ln -sf /opt/ansible-lint/bin/ansible-playbook /usr/local/bin/ansible-playbook

# Latest coding agents (selected via build-args INSTALL_PI / INSTALL_AGY).
ARG INSTALL_PI=1
ARG INSTALL_AGY=0
# settings.json is templated by Ansible into /var/lib/devbox/images/workspace/src (reused by devbox-image-refresh).
COPY settings.json /tmp/settings.json
RUN set -eu; \
    : > /etc/devbox-agents; \
    if [ "${INSTALL_PI}" = "1" ]; then \
      npm install --global --no-audit --no-fund "@earendil-works/pi-coding-agent@latest"; \
      jq -r '.packages[]' /tmp/settings.json | while read -r pkg; do pi install "$pkg"; done; \
      mkdir -p /opt/pi-ask-user; \
      npm install --prefix /opt/pi-ask-user --omit=peer --no-audit --no-fund "@juicesharp/rpiv-ask-user-question@latest" "@juicesharp/rpiv-i18n@latest"; \
      npm cache clean --force; \
      mv /usr/local/bin/pi /usr/local/bin/pi-real; \
      printf '#!/bin/sh\ncase "${1:-}" in install|remove|update|list|config|--version|-v|--help|-h) exec /usr/local/bin/pi-real "$@" ;; esac\nif [ "${DEVBOX_NO_ASK_USER:-0}" != "1" ] && [ -d /opt/pi-ask-user/node_modules/@juicesharp/rpiv-ask-user-question ]; then\n  exec /usr/local/bin/pi-real --extension /opt/pi-ask-user/node_modules/@juicesharp/rpiv-ask-user-question "$@"\nfi\nexec /usr/local/bin/pi-real "$@"\n' > /usr/local/bin/pi; \
      chmod 0755 /usr/local/bin/pi; \
      install -D -m 0600 /tmp/settings.json /root/.pi/agent/settings.json; \
      (printf '{"type":"get_commands"}\n'; sleep 5) | timeout 60 /usr/local/bin/pi --mode rpc --no-session >/dev/null 2>&1 || true; \
      echo pi >> /etc/devbox-agents; \
    fi; \
    if [ "${INSTALL_AGY}" = "1" ]; then \
      manifest="$(curl -fsSL --retry 3 "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json")"; \
      agy_url="$(printf '%s' "$manifest" | jq -r '.url // empty')"; \
      agy_sha512="$(printf '%s' "$manifest" | jq -r '.sha512 // empty')"; \
      [ -n "$agy_url" ] && [ -n "$agy_sha512" ] || { echo "missing agy manifest url/sha512" >&2; exit 1; }; \
      curl -fsSL --retry 3 -o /tmp/agy.tar.gz "$agy_url"; \
      echo "${agy_sha512}  /tmp/agy.tar.gz" | sha512sum -c --quiet -; \
      tar -xzf /tmp/agy.tar.gz -C /tmp antigravity; \
      install -m 0755 /tmp/antigravity /usr/local/bin/agy; \
      rm -f /tmp/agy.tar.gz /tmp/antigravity; \
      mkdir -p /root/.gemini/antigravity-cli; \
      chmod 700 /root/.gemini /root/.gemini/antigravity-cli; \
      echo antigravity >> /etc/devbox-agents; \
    fi; \
    rm -f /tmp/settings.json

# Pi models.json is mounted read-only from /etc/devbox/pi-models.json at microVM creation.
COPY devbox-warmup.sh /usr/local/bin/devbox-warmup
COPY verify-tools.sh /usr/local/bin/verify-tools
RUN chmod 0755 /usr/local/bin/devbox-warmup /usr/local/bin/verify-tools \
 && git config --system init.defaultBranch main \
 && git config --system pull.rebase false \
 && git config --system core.editor nano \
 && verify-tools

WORKDIR /workspace
CMD ["/bin/bash"]
