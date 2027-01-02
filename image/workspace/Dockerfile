# Sandbox OCI image (rolling latest toolchain; refreshed nightly via buildah --pull=newer --no-cache).

ARG BASE=debian:bookworm-slim
FROM ${BASE}

ENV DEBIAN_FRONTEND=noninteractive \
    CHROME_BIN=/usr/bin/chromium \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

# Base system, Docker daemon (per-workspace storage via msb --mount-owned), and headless Chromium.
RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends \
      bash ca-certificates coreutils curl fd-find file git git-lfs gnupg iputils-ping jq less libcap2-bin \
      iproute2 traceroute bind9-dnsutils netcat-openbsd tcpdump lsof wget rsync \
      openssh-client procps python3 python3-venv python3-pip \
      ripgrep unzip zip tree sqlite3 poppler-utils nano xz-utils build-essential make \
      chromium xvfb fonts-dejavu-core fonts-liberation fonts-noto-color-emoji \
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
    curl -fsSL --retry 3 -o SHASUMS256.txt "https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt"; \
    grep "linux-x64\.tar\.xz\$" SHASUMS256.txt > node.sum; \
    node_archive="$(awk '{print $2}' node.sum)"; \
    curl -fsSL --retry 3 -o "$node_archive" "https://nodejs.org/dist/latest-v24.x/${node_archive}"; \
    sha256sum -c --quiet node.sum; \
    tar -xJf "$node_archive" -C /usr/local --strip-components=1 --exclude CHANGELOG.md --exclude LICENSE; \
    cd /; rm -rf /tmp/node; \
    npm config set fund false --global; \
    npm config set update-notifier false --global; \
    npm install --global --no-audit --no-fund "@ast-grep/cli@latest"; \
    npm cache clean --force

# Latest verification & IaC toolchain (resolved from GitHub releases/latest + official checksums).
RUN set -eu; cd /tmp; \
    gh_ver() { curl -fsSLI --retry 3 -o /dev/null -w '%{url_effective}' "https://github.com/$1/releases/latest" | sed 's|.*/v||'; }; \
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
    ln -sf /opt/ansible-lint/bin/ansible-playbook /usr/local/bin/ansible-playbook; \
    uv_ver="$(curl -fsSLI --retry 3 -o /dev/null -w '%{url_effective}' "https://github.com/astral-sh/uv/releases/latest" | sed 's|.*/tag/v\?||')"; \
    uv_asset="uv-x86_64-unknown-linux-gnu.tar.gz"; \
    uv_base="https://github.com/astral-sh/uv/releases/download/${uv_ver}"; \
    curl -fsSL --retry 3 -o "/tmp/${uv_asset}" "${uv_base}/${uv_asset}"; \
    curl -fsSL --retry 3 -o "/tmp/${uv_asset}.sha256" "${uv_base}/${uv_asset}.sha256"; \
    (cd /tmp && sha256sum -c --quiet "${uv_asset}.sha256"); \
    tar -xzf "/tmp/${uv_asset}" -C /usr/local/bin --strip-components=1; \
    rm -f "/tmp/${uv_asset}" "/tmp/${uv_asset}.sha256"

# Latest coding agents (separate layers so config edits do not invalidate heavy tool downloads).
RUN : > /etc/devbox-agents

ARG INSTALL_AGY=0
RUN set -eu; \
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
    fi

ARG INSTALL_VIBE=0
RUN set -eu; \
    if [ "${INSTALL_VIBE}" = "1" ]; then \
      UV_TOOL_DIR=/opt/vibe-tools UV_TOOL_BIN_DIR=/usr/local/bin UV_PYTHON_INSTALL_DIR=/opt/vibe-python \
        /usr/local/bin/uv tool install --python 3.14 --compile-bytecode --quiet mistral-vibe; \
      /usr/local/bin/uv cache clean; \
      mkdir -p /root/.config/python_keyring /root/.vibe; \
      chmod 700 /root/.vibe; \
      printf '[backend]\ndefault-keyring=devbox_vibe_keyring.DevboxVibeKeyring\n' > /root/.config/python_keyring/keyringrc.cfg; \
      printf '{"version": 1, "mechanism": "oidc", "source": "explicit", "ignore_shell_api_key": true}\n' > /root/.vibe/auth_mechanism.json; \
      printf 'theme = "auto"\nenable_telemetry = false\n' > /root/.vibe/config.toml; \
      chmod 600 /root/.vibe/auth_mechanism.json /root/.vibe/config.toml; \
      echo mistral-vibe >> /etc/devbox-agents; \
    fi

ARG INSTALL_PI=1
# settings.json is templated by Ansible into /var/lib/devbox/images/workspace/src (reused by devbox-image-refresh).
COPY settings.json /tmp/settings.json
RUN set -eu; \
    if [ "${INSTALL_PI}" = "1" ]; then \
      npm install --global --no-audit --no-fund "@earendil-works/pi-coding-agent@latest"; \
      pkgs="$(jq -r '.packages[]' /tmp/settings.json)"; \
      for pkg in $pkgs; do pi install "$pkg"; done; \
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
    rm -f /tmp/settings.json

COPY devbox_vibe_keyring.py /tmp/devbox_vibe_keyring.py
RUN set -eu; \
    if [ "${INSTALL_VIBE}" = "1" ]; then \
      vibe_site="$(/opt/vibe-tools/mistral-vibe/bin/python -c 'import site; print(site.getsitepackages()[0])')"; \
      install -D -m 0644 /tmp/devbox_vibe_keyring.py "${vibe_site}/devbox_vibe_keyring.py"; \
      /opt/vibe-tools/mistral-vibe/bin/python -m compileall -q "${vibe_site}/devbox_vibe_keyring.py"; \
    fi; \
    rm -f /tmp/devbox_vibe_keyring.py

# Pi models.json and web-search.json are mounted read-only from /etc/devbox/ at microVM creation.
COPY devbox-warmup.sh /usr/local/bin/devbox-warmup
COPY verify-tools.sh /usr/local/bin/verify-tools
RUN chmod 0755 /usr/local/bin/devbox-warmup /usr/local/bin/verify-tools \
 && mkdir -p /root/.agents/skills /root/.gemini/config \
 && ln -sfn /root/.agents/skills /root/.gemini/config/skills \
 && git config --system init.defaultBranch main \
 && git config --system pull.rebase false \
 && git config --system core.editor nano \
 && verify-tools

WORKDIR /workspace
CMD ["/bin/bash"]
