# Sandbox OCI image ordered by change frequency (base, harness, toolchain, config).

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

# Node tarball (checksum-verified) and ast-grep via npm (cached across nightly Pi refreshes).
ARG NODE_VERSION=22.23.5
ARG ASTGREP_VERSION=0.51.2
RUN node_archive="node-v${NODE_VERSION}-linux-x64.tar.xz" \
 && mkdir -p /tmp/node \
 && cd /tmp/node \
 && curl -fsSL -o SHASUMS256.txt "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt" \
 && grep " ${node_archive}\$" SHASUMS256.txt > node.sum \
 && curl -fsSL -o "$node_archive" "https://nodejs.org/dist/v${NODE_VERSION}/${node_archive}" \
 && sha256sum -c --quiet node.sum \
 && tar -xJf "$node_archive" -C /usr/local --strip-components=1 --exclude CHANGELOG.md --exclude LICENSE \
 && cd / && rm -rf /tmp/node \
 && npm config set fund false --global \
 && npm config set update-notifier false --global \
 && npm install --global --no-audit --no-fund "@ast-grep/cli@${ASTGREP_VERSION}" \
 && npm cache clean --force

# Checksum-verified verification toolchain.
ARG TOFU_VERSION=1.13.9
ARG TOFU_SHA=b34b327cc1ef07178207b6f2cd1f5276537d3e5b7be316500f6dac50d4c0a857
ARG TFLINT_VERSION=0.66.0
ARG TFLINT_SHA=22be11cadc25cd02401e94c0ccc91aa63467debb8485c2a755d98f4c0a9d1e2e
ARG TRIVY_VERSION=0.76.2
ARG TRIVY_SHA=bc0fc726e017b8927a62b2d3531d7a84ee01769daf5c99ed866dced54089fdbf
ARG GITLEAKS_VERSION=8.30.1
ARG GITLEAKS_SHA=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
ARG SOPS_VERSION=3.13.3
ARG SOPS_SHA=e5bec3346a873ae91d871550f3e698c1aad962aff462a080e40f25fde17fef6b
ARG ANSIBLE_LINT_VERSION=25.9.2
RUN set -eu; cd /tmp; \
    fetch() { curl -fsSL --retry 3 -o "$3" "$1"; echo "$2  $3" | sha256sum -c --quiet -; }; \
    fetch "https://github.com/opentofu/opentofu/releases/download/v${TOFU_VERSION}/tofu_${TOFU_VERSION}_linux_amd64.tar.gz" "$TOFU_SHA" tofu.tar.gz; \
      tar -xzf tofu.tar.gz -C /usr/local/bin tofu; \
    fetch "https://github.com/terraform-linters/tflint/releases/download/v${TFLINT_VERSION}/tflint_linux_amd64.zip" "$TFLINT_SHA" tflint.zip; \
      unzip -q -o tflint.zip -d /usr/local/bin tflint; \
    fetch "https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/trivy_${TRIVY_VERSION}_Linux-64bit.tar.gz" "$TRIVY_SHA" trivy.tar.gz; \
      tar -xzf trivy.tar.gz -C /usr/local/bin trivy; \
    fetch "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" "$GITLEAKS_SHA" gitleaks.tar.gz; \
      tar -xzf gitleaks.tar.gz -C /usr/local/bin gitleaks; \
    fetch "https://github.com/getsops/sops/releases/download/v${SOPS_VERSION}/sops-v${SOPS_VERSION}.linux.amd64" "$SOPS_SHA" /usr/local/bin/sops; \
    chmod 0755 /usr/local/bin/tofu /usr/local/bin/tflint /usr/local/bin/trivy /usr/local/bin/gitleaks /usr/local/bin/sops; \
    rm -f tofu.tar.gz tflint.zip trivy.tar.gz gitleaks.tar.gz; \
    python3 -m venv /opt/ansible-lint \
 && /opt/ansible-lint/bin/pip install --quiet --no-cache-dir "ansible-lint==${ANSIBLE_LINT_VERSION}" \
 && ln -sf /opt/ansible-lint/bin/ansible-lint /usr/local/bin/ansible-lint \
 && ln -sf /opt/ansible-lint/bin/ansible-playbook /usr/local/bin/ansible-playbook

# Fast-moving layer: Pi (latest) + extensions; PI_REFRESH busts only this layer on nightly rebuilds.
ARG PI_VERSION=latest
ARG PI_REFRESH=static
COPY settings.json /tmp/settings.json
RUN set -eu; : "${PI_REFRESH}"; \
    npm install --global --no-audit --no-fund "@earendil-works/pi-coding-agent@${PI_VERSION}" \
 && jq -r '.packages[]' /tmp/settings.json | while read -r pkg; do pi install "$pkg"; done \
 && mkdir -p /opt/pi-ask-user \
 && npm install --prefix /opt/pi-ask-user --no-audit --no-fund "@juicesharp/rpiv-ask-user-question" \
 && npm cache clean --force \
 && mv /usr/local/bin/pi /usr/local/bin/pi-real \
 && printf '#!/bin/sh\ncase "${1:-}" in install|remove|update|list|config|--version|-v|--help|-h) exec /usr/local/bin/pi-real "$@" ;; esac\nif [ "${DEVBOX_NO_ASK_USER:-0}" != "1" ] && [ -d /opt/pi-ask-user/node_modules/@juicesharp/rpiv-ask-user-question ]; then\n  exec /usr/local/bin/pi-real --extension /opt/pi-ask-user/node_modules/@juicesharp/rpiv-ask-user-question "$@"\nfi\nexec /usr/local/bin/pi-real "$@"\n' > /usr/local/bin/pi \
 && chmod 0755 /usr/local/bin/pi

# Pi models.json is mounted read-only from /etc/devbox/pi-models.json at microVM creation.
COPY devbox-warmup.sh /usr/local/bin/devbox-warmup
COPY verify-tools.sh /usr/local/bin/verify-tools
COPY virtiofs-xattr-shim.c /tmp/virtiofs-xattr-shim.c
RUN gcc -shared -fPIC -O2 /tmp/virtiofs-xattr-shim.c -o /usr/local/lib/virtiofs-xattr-shim.so -ldl \
 && rm -f /tmp/virtiofs-xattr-shim.c \
 && printf '#!/bin/sh\nexec env LD_PRELOAD=/usr/local/lib/virtiofs-xattr-shim.so /bin/ls "$@"\n' > /usr/local/bin/ls \
 && chmod 0755 /usr/local/bin/devbox-warmup /usr/local/bin/verify-tools /usr/local/bin/ls \
 && install -D -m 0600 /tmp/settings.json /root/.pi/agent/settings.json \
 && rm -f /tmp/settings.json \
 && git config --system init.defaultBranch main \
 && git config --system pull.rebase false \
 && git config --system core.editor nano \
 && verify-tools

WORKDIR /workspace
CMD ["/bin/bash"]
