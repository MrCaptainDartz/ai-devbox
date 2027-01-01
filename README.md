# AI Devbox

OpenTofu + Ansible to provision a **Proxmox VE** VM as a 24/7 **AI development hub** built around **Paseo** and **microsandbox (`msb`)**.

- **No forge or gateway credentials inside agents.** Forge SSH keys, forge API tokens, and LiteLLM/Ollama provider keys stay in separate host accounts and are relayed or substituted outside the microVM. *(Optional subscription-bound CLIs — `antigravity` OAuth and `mistral-vibe` OIDC — share their user session into microVMs via `/var/lib/devbox/secrets/agy-auth` or `/run/devbox-vibe-keyring.json` + `devbox-vibe-keyring`; those subscription sessions are therefore readable inside microVMs and by `devbox`.)*
- **One KVM microVM per workspace.** Every workspace gets its own Linux kernel, standalone Git clone, and Docker daemon.
- **Always-on VM, thin client laptop & mobile.** Everything runs 24/7 on the VM; Paseo Desktop connects over SSH (`127.0.0.1:6767`), with optional CIDR-restricted direct access (`paseo_server_direct_cidrs`) for Paseo Mobile over VPN.

---

## Architecture & Isolation

The primary hard security boundary is **microVM → host** (KVM + `msb` per-workspace network rules + host-side secret substitution). On the host, separate service accounts keep raw credentials and `/dev/kvm` isolated from each other, and `nftables` restricts outbound egress per UID (`paseo`, `infer-gateway`, `ollama`). Because `paseo` orchestrates `devbox-workspace` and holds the loopback microVM SSH key, treat `paseo` (and any `paseo_extra_plugins`) as part of the operator trust boundary rather than an untrusted sandbox.

| Account / Zone | Role | Holds | Cannot access |
|---|---|---|---|
| **Laptop (Paseo Desktop)** | Thin client (UI / CLI) | Operator SSH key + Paseo password | Working clones, forge keys, KVM |
| **`paseo`** *(host)* | Paseo daemon + `paseo-msb` plugin + `devbox-vibe-keyring` (`127.0.0.1:6770`) | `PASEO_PASSWORD`, loopback microVM SSH key, optional Mistral Vibe OIDC + keyring bearer token (`0600`), narrow `sudo` for `devbox-workspace` (no `exec`), `devbox-gateway`, `devbox-ollama`, and `devbox-host-ctl` (`refresh-image` / `reboot`) | Raw forge keys/tokens, raw LLM API keys, `/dev/kvm`, direct host LAN (`nftables` drop) |
| **`devbox`** *(host)* | Owns KVM microVMs (`msb`) & workspaces | `/dev/kvm`, `/var/lib/devbox/secrets/` (`0700`, custom API secrets, `forges/<forge>.token` `0600`, optional `agy-auth/`), workspace clones | Forge SSH keys, LLM API keys (LiteLLM/Ollama), Paseo DB/password |
| **`git-broker`** *(host)* | Loopback SSH Git relay (`127.0.0.1:2222`) | Forge machine-account SSH keys (`0700`) | Forge API tokens, microVMs, LLM keys |
| **`infer-gateway`** *(host)* | Loopback LiteLLM proxy (`127.0.0.1:4000`) | External LLM provider keys (`0700`); `nftables` limits egress to loopback upstream + declared `api_base` targets + public Internet | Forge keys, microVMs, Paseo, undeclared LAN |
| **`ollama`** *(host, optional)* | Loopback Ollama daemon (`127.0.0.1:11434`) | Ollama `:cloud` credentials (`0700`); `nftables` blocks all LAN | Forge keys, microVMs, Paseo, LAN |
| **`Worker` microVM** | Coding + Docker (`WORKER` / `WORKER · LAN`) | Ephemeral 1-repo relay SSH key, optional `$FORGE_TOKEN`, optional LAN rules | Real forge/LLM API keys, Paseo (`6767`/`6768`/`6769`), unapproved LAN, other repos |
| **`Full Access` microVM** | Manual project/scratch work + delegation (`FULL` / `FULL · LAN`, UI-only) | Same as `Worker` + Paseo MCP (`6767`) & Pi bridge (`6768`) | Real forge/LLM API keys, `/projects:ro`, bots relay (`6769`), creating `Full Access`/`Bot` |
| **`Bot` microVM** | 24/7 orchestrator (`BOT` / `BOT · LAN`, UI-only) | Persistent `/workspace`, `/projects:ro`, Paseo MCP, optional LAN rules | Git push keys, forge/LLM API keys, Docker, unapproved LAN, creating `Bot`/`Full Access` |

```text
Laptop (Paseo Desktop)
  └── ssh://paseo@<vm> (PermitOpen 127.0.0.1:6767 only + Paseo password)

Proxmox VE VM (Ubuntu, cpu_type = host → /dev/kvm)
├── paseo          paseo-server (127.0.0.1:6767) + plugin paseo-msb (fail-closed)
│                  /opt/paseo-bin/git (relays git inside microVMs) · /usr/local/bin/devbox-wrap
│                  /home/paseo/projects/ (mirrors) · /home/paseo/bot/ (bot anchor)
├── devbox         msb microVMs (loopback SSH 127.0.0.1:2300-2399, port forwards 2400-2499)
│                  ├── worker: public Internet, host:4000, host:2222, forge/API:443 (+ optional LAN rules)
│                  ├── full: same as worker + host:6767 (MCP) & host:6768 (Pi bridge), manual UI-only
│                  └── bot: public Internet, host:4000, host:6767 (MCP), host:6768, /projects:ro (+ optional LAN rules)
├── git-broker     127.0.0.1:2222 SSH relay (upload-pack, receive-pack, lfs-authenticate; 1 key per repo)
└── infer-gateway  127.0.0.1:4000 LiteLLM proxy (model aliases + rate limits)
```

---

## Repository Layout

```text
.
├── iac/                            OpenTofu config for the Proxmox VE VM (cloud-init, CPU host/KVM, 40 GiB OS + 120 GiB XFS reflink disk for msb)
│   └── terraform.tfvars.example
├── image/workspace/                OCI image `devbox/workspace:1` (Debian, Pi, Antigravity, Docker, dev/IaC/net tools)
│   ├── Dockerfile
│   ├── devbox-warmup.sh            Background dockerd startup inside workers
│   └── verify-tools.sh             Build-time & live audit toolchain verification
└── ansible/
    ├── playbook.yml                Main provisioning playbook
    ├── audit.yml                   Read-only security & health audit
    ├── group_vars/all.yml.example  All configurable variables (models, forges, quotas, ports)
    ├── inventory/inventory.yml.example
    ├── templates/pi-settings.json.j2 Base Pi settings & extensions for the workspace image build
    ├── templates/pi-web-search.json.j2 Shared Pi web search config (mounted read-only in guests)
    └── roles/
        ├── base/hardening          system_timezone, essential_packages, security_hardening
        ├── users                   dev_user, sandbox_user
        ├── firewall                Unified native `nftables` host firewall + per-UID egress (`paseo`, `infer-gateway`, `ollama`)
        ├── inference               uv, ollama, inference_gateway (LiteLLM)
        ├── git_broker              Loopback SSH Git/LFS relay + forge host/API declarations
        ├── devbox                  `msb` runtime, `devbox-workspace`, `devbox-idle-stop` timer
        ├── workspace_image         Buildah image builder + daily refresh timer
        ├── paseo_server            Paseo daemon, `paseo-msb` plugin, `devbox-wrap`, `devbox-import`
        └── audit                   Live probes for nftables, egress, listeners, microVMs, hardening, and plugins
```

---

## Quickstart

### Prerequisites

- A **Proxmox VE** host with an API token and a datastore with `snippets` enabled.
- **OpenTofu** and **Ansible** (`ansible-galaxy collection install -r ansible/requirements.yml`).
- An **ssh-agent** loaded with your operator SSH key.
- A Git forge (e.g. Forgejo, GitHub) with a machine-account SSH key and optional API token (`write:repository`; for GitHub API access, add `api_hosts: [api.github.com]` on the `github.com` forge entry).

### Day-1 (Ansible) vs Day-2 (Paseo UI)

Ansible is designed as a **from-scratch provisioner and optional upsert kickstart**: deploy the VM once with Ansible, then live in Paseo's **Devbox** screen without having to re-run playbooks for daily work.

- **Managed by Ansible (re-run playbook to change)**: OS hardening & firewall (`nftables`, `paseo_server_direct_cidrs`, `devbox_workspace_forward_direct_cidrs`, `inference_gateway_allowed_lan_bases`, `devbox_workspace_lan_enabled`), custom root CAs (`system_ca_certs`), admin SSH keys (`dev_ssh_keys`), pinned runtime versions (`msb`, `LiteLLM`, `Node`), disk/host capacity limits, and `image/workspace/Dockerfile` packages. All three supported coding agents (`pi`, `antigravity`, `mistral-vibe`) are installed by default.
- **Managed in Paseo (`Devbox` screen + `Settings → Providers`)**: projects, Git forges & credentials, custom API secrets, agent sign-ins & Gateway/Pi models, Day-2 settings (Git author, idle auto-sleep, default Worker RAM, Pi default thinking level), provider/model visibility, Paseo & `paseo-bots` self-updates.
- **Upsert kickstart**: declaring `git_broker_forges`, `inference_gateway_models`, `devbox_workspace_secrets`, or Day-2 settings (`devbox_git_user_*`, `devbox_workspace_idle_stop_minutes`, `devbox_workspace_memory_mb`, `pi_default_thinking_level`) in `all.yml` inserts or updates those declared entries on an Ansible run **without deleting entries created in the Paseo UI** (leave settings commented out in `all.yml` to preserve UI edits, and remove kickstarted items from `all.yml` when deleting them from the UI).

### Configure & Deploy

```bash
cp iac/terraform.tfvars.example iac/terraform.tfvars
cp ansible/inventory/inventory.yml.example ansible/inventory/inventory.yml
cp ansible/group_vars/all.yml.example ansible/group_vars/all.yml
```

Provision the VM, configure everything, and verify with the audit playbook:

```bash
cd iac && tofu init && tofu apply
cd ../ansible
ansible-playbook -i inventory/inventory.yml playbook.yml
ansible-playbook -i inventory/inventory.yml audit.yml
```

If using Ollama Cloud, `antigravity`, or `mistral-vibe`, you can sign in directly from Paseo (**Devbox → Agents**), or from SSH using the exported files in `ansible/output/` (`ollama-signin-url.txt`, `devbox-agy-login.txt`, `devbox-vibe-login.txt`).

### Targeted Updates

```bash
# Fast targeted updates
ansible-playbook -i inventory/inventory.yml playbook.yml --tags firewall
ansible-playbook -i inventory/inventory.yml playbook.yml --tags paseo
ansible-playbook -i inventory/inventory.yml playbook.yml --tags devbox
ansible-playbook -i inventory/inventory.yml playbook.yml --tags image -e workspace_image_mode=always
```

`devbox-image-refresh.timer` also refreshes `devbox/workspace:1` daily at `04:00` for newly created sandboxes.

---

## Using Paseo + `paseo-msb`

1. **Connect Paseo Desktop / Mobile**:
   - **Desktop** (**Settings → Add host → Remote SSH**): `ssh://paseo@<vm-ip>` + password from `ansible/output/paseo-password.txt` (generated once, `0600`, gitignored).
   - **Mobile over VPN/LAN** (optional): set `paseo_server_direct_cidrs` in `all.yml` to your VPN/LAN IPv4 CIDRs (apply with `--tags firewall,devbox,paseo`), then use **Add host → Direct connection** (`<vm-ip>`, port `6767`, SSL off) + the same password.
2. **Manage projects** from **Devbox → Projects** in the sidebar, via a Bot (`devbox_import_project` / `devbox_sync_projects`), or over SSH:
   ```bash
   ssh paseo@<vm> "devbox-import --forge forgejo --repo Owner/name"
   ssh paseo@<vm> "devbox-import --url https://github.com/owner/repo.git"
   ssh paseo@<vm> "devbox-import --sync [forge/Owner/name]"
   ```
3. **Create workspaces** (auto-stopped after `devbox_workspace_idle_stop_minutes`, default `30` min once idle, except Bots and workspaces with **Keep alive** enabled):
   - **Profiles** (sidebar badges: `WORKER`, `FULL`, `BOT`, plus network suffixes `· INFER`, `· OFFLINE`, `· OFFLINE · FORGE`, `· LAN`, `· INFER · LAN`, `· LAN ONLY`, `· LAN ONLY · FORGE`):
     - **`Worker`** *(default)*: isolated Git clone (or projectless scratch) + Docker, no Paseo control.
     - **`Full Access`** *(UI-only)*: same project/scratch + Docker microVM as a Worker, plus Paseo tools (`devbox_create_workspace`, `devbox_list_secrets`, `devbox_sync_projects`, `devbox_import_project`) to work directly, spawn subagents in the same workspace, or delegate to isolated Workers. No `/projects:ro` and no `paseo-bots` relay.
     - **`Bot`** *(UI-only)*: 24/7 orchestrator with persistent `/workspace`, read-only `/projects:ro`, and Paseo tools (`devbox_list_secrets`, `devbox_create_workspace`, etc.; no Git push keys, no Docker, no agent terminals). Toggle native `/home/paseo/bot` (`paseo_native_bot_enabled`) and `@oliexe/paseo-bots` (`paseo_bots_plugin_enabled`, relay `127.0.0.1:6769`) in `all.yml`.
   - **Network policy & custom API secrets** *(configurable in **New workspace** and the **Sandbox** popover on all 3 profiles)*:
     - **Internet** (`--internet allow|inference|deny`, default `allow`):
       - `Allow`: public Internet + DNS + AI inference.
       - `Inference`: blocks public Internet and filters DNS strictly to the configured cloud inference endpoints (`devbox_workspace_inference_agy_hosts` / `devbox_workspace_inference_vibe_hosts` over `--tls-intercept` `:443`) plus local `host:4000` (LiteLLM/Ollama) and `host:6770` (Vibe keyring).
       - `Deny`: blocks public Internet, external DNS, cloud agents, Antigravity OAuth sync, Pi `web-search.json`, and the Vibe keyring port (`6770`; `/run/devbox-vibe-keyring.json` cannot reach the host daemon); keeps `host:4000` (select a local model if cloud aliases are configured in LiteLLM) and mode-required Paseo ports. On declared forge repos, **Forge** stays enabled by default (`Offline · Forge` / `LAN only · … · Forge`) — switch **Forge** off as well for a strict air-gap.
     - **LAN** (`--lan-allow`, default `Deny`): `Deny`, `Private`, or custom RFC1918 `IP/CIDR[:proto[:port]]` (composable with any Internet mode, including LAN-only). From a **Bot** or **Full Access** agent, `devbox_create_workspace` inherits and caps the child Worker's `internet`/`forgeAccess` to the parent workspace's policy (auto-approves without `lanAllow` or `secrets`; opens an in-chat approval card whenever `lanAllow` and/or `secrets` + `reason` is requested), and `devbox_import_project`/`devbox_sync_projects` are omitted when the parent has `Internet: Deny` or `Forge: Deny`.
     - **Forge** (`--forge-access allow|deny`, default on for declared forge repos): toggle off to explicitly block `git-broker` (`host:2222`) and the forge host/API (including over public Internet by hostname or LAN by hostname & private IP; combine with `Internet: Deny` or `Inference` to also block hardcoded public IPs), and omit `$FORGE_TOKEN` / SSH keys from the microVM after host-side cloning (re-enableable anytime via **Sandbox** rebuild).
     - **API secrets & Forges** (`--secret <name>`, opt-in per workspace, off by default; `rebuild --secret` replaces the attached list): manage host-proxied API tokens in **Devbox → Secrets** (add, rotate value, or delete — delete and re-add to change hosts/port/env; CLI `secret set` reads the value from `stdin`; or pre-populate via `devbox_workspace_secrets` in `all.yml`, where re-running Ansible with a configured `value_src` overwrites that entry). Secret values are stored write-only under `/var/lib/devbox/secrets/` (`devbox:devbox 0700`, never readable back from disk by `paseo` or microVMs) and substituted outside KVM via `msb --secret` + `--tls-intercept` (including custom HTTPS ports and IPv4 targets), while auto-opening `allow@<host>:tcp:<port>` so LAN/homelab APIs work even with `LAN: Deny` (private targets are still blocked if `devbox_workspace_lan_enabled: false`). Rotating a value takes effect on **Sleep → Wake** (or next **Wake**); stopped/archived workspaces referencing a deleted or spec-changed secret require **Rebuild** before waking. Bots/Full Access agents can discover available metadata via `devbox_list_secrets` and request them in `devbox_create_workspace({ secrets, reason })` (gated by operator approval in chat — an agent-level UX gate, as `paseo` itself is in the operator trust boundary and holds sudoers for `devbox-workspace secret *` / `forge *`). Git **Forges** live in a single dynamic registry (`/etc/git-broker/forges.json` + derived `known_hosts` + `/var/lib/devbox/secrets/forges/index.json` mirror) and can be added (with live SSH host-key scan + fingerprint check and in-broker ECDSA P-384 key generation; operator-declared LAN/private forges remain allowed independently of `devbox_workspace_lan_enabled`, while loopback/metadata/host-local IPs are blocked), rotated (`SSH key` / `API token`), or deleted (blocked while used by imported projects or non-archived workspaces; cleans up archived workspaces) directly from **Devbox → Forges** (`git_broker_forges` in `all.yml` is an optional upsert-only kickstart that can be `[]` and preserves UI-added forges — removing an entry from `all.yml` does not delete it from the host, and deleting a kickstart entry in the UI is re-seeded on the next Ansible run unless also removed from `all.yml`; `add-forge` refuses overwriting an existing forge and clears any orphan token so `paseo` cannot redirect an existing forge's `$FORGE_TOKEN` or SSH key).
   - **Branches & port forwarding**: name a branch with the pencil icon, and use **Ports** (globe icon) in the workspace header on `Worker`, `Full Access`, and `Scratch` workspaces to forward a guest HTTP port to `127.0.0.1:2400-2499`.
     - **Direct desktop HTTPS** *(optional)*: set `devbox_workspace_forward_direct_cidrs` in `all.yml` (prefer `/32` on a shared LAN — forwarded ports have no extra auth beyond the CIDR filter; apply with `--tags firewall,paseo,devbox` and recreate any LAN microVMs to inherit the forward-port deny rule) to also expose `https://<vm-ip>:<port>` over TLS 1.3 (ECDSA P-384 + PQ hybrid key exchange; override bind IP with `devbox_workspace_forward_tls_ip`). Trust the IP-constrained CA exported to `ansible/output/devbox-forward-ca.crt` once (`sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ansible/output/devbox-forward-ca.crt` on macOS, or import into Firefox; re-import if the VM IP changes).
   - **Sandbox rebuild & settings**: use **Sandbox** in the workspace header (beside **Ports**, available on `Worker`, `Full Access`, `Scratch`, and `Bot`) to put the microVM to **Sleep** / **Wake** it, toggle **Keep alive** (`devbox-workspace keep-alive <instance> on|off`, skips `devbox-idle-stop` on `Worker`/`Full Access`), rebuild the microVM in place onto the latest image/rules, or change its RAM (`Worker`/`Full Access`) and Network policy (`Internet`, `LAN`, `Forge`). The header icon turns amber when the image recipe or sandbox config/rules changed (nightly image rebuilds appear as a neutral note in the popover). Rebuilding preserves `/workspace`, Pi/Antigravity/Vibe sessions, and Paseo history, resets OS packages outside `/workspace`, Docker state, open terminals, and active port forwards, and leaves the rebuilt microVM sleeping so it wakes cleanly on next use without piling up host RAM.
   - **Agents, accounts & inference gateway**: all three coding agents (`pi`, `antigravity`, `mistral-vibe`) are installed by default (optional host-side UI plugins live in `paseo_extra_plugins`); enable/disable providers and filter visible models in Paseo's **Settings → Providers**. Use **Devbox → Agents** to:
     - **Sign in / Sign out** of **Antigravity** (Google OAuth PKCE link + code paste, mirrored to `/var/lib/devbox/secrets/agy-auth` via `sudo -u devbox`), **Mistral Vibe** (native OIDC Device Code flow + background `devbox-vibe-refresh.timer` every 5 min keeping both `id_token` and `access_token` fresh for usage & microVMs via `devbox-vibe-keyring`), and **Ollama Cloud** (`ollama.com/connect` link via `sudo -u ollama`, zero local `ollama pull` needed).
     - **Manage Gateway / Pi models** (add Ollama Cloud models from the live `ollama.com` catalog with auto-detected context window & capabilities, or external OpenAI / Anthropic / OpenRouter / chained LiteLLM endpoints; edit compaction reserve/keep-recent tokens, external capabilities/context, and write-only API keys stored `0600` under `/etc/inference-gateway/keys/` via `/usr/local/sbin/devbox-gateway`, or delete aliases). `inference_gateway_models` in `all.yml` acts as an optional upsert-only kickstart; UI-added `api_base` URLs are restricted to local Ollama, public HTTPS, or LAN bases explicitly whitelisted by Ansible (`nftables` is never modified from Paseo), and `/etc/devbox/pi-settings.json` is mounted read-only into microVMs so compaction settings update on **Sleep → Wake** without rebuilding the OCI image. `rpiv-ask-user-question` is on by default for human sessions and off for agent-spawned subagents.
   - **Day-2 settings**: open **Devbox → Settings** to change the default Git author (`user.name` / `user.email`), idle Worker auto-sleep timeout (`0` = disabled), default Worker RAM preset, and Pi's default thinking level (`off`..`max`) without re-running Ansible.
   - **System health & operations**: open **Devbox → Health** for host diagnostics (RAM, CPU load, uptime, OS and XFS microsandbox disks, pending `/var/run/reboot-required` notice, systemd services and nightly/Vibe refresh jobs, internal broker sockets, 24h `msb` secret-violation counter, workspace counts, and Top 3 active workspaces by RAM and disk via `devbox-workspace diag`) plus day-2 actions: **Sleep** directly from Top RAM, **Rebuild all** outdated workspaces (with confirmation, leaving rebuilt VMs sleeping), **Purge archives** (`devbox-workspace purge-archives`), on-demand **Refresh image**, and **Reboot** (`devbox-host-ctl`).
   - **RAM & quotas**: `Worker` / `Full Access` microVMs default initially to `4 GiB` (editable in **Devbox → Settings**; Bots use `2 GiB`), with selectable presets (`4/8/12/16/32 GiB`, filtered to `≤ host RAM - 2 GiB`) in **New workspace**, `devbox_create_workspace({ memory })`, and `devbox-workspace create --memory-gb`. MicroVM RAM is demand-paged (intentional overcommit), while creation/resume enforces free disk (`>= 15 GiB`) and free host RAM (`>= 3 GiB`). Archiving stops the microVM, revokes its relay key, and keeps up to `devbox_workspace_max_archived` (`40`) restorable archives (auto-evicted down to `4` if disk runs low).
4. **Maintenance**:
   ```bash
   ssh paseo@<vm> "sudo -n -u devbox devbox-workspace ls"          # add --json for internet/forgeAccess details
   ssh paseo@<vm> "sudo -n -u devbox devbox-workspace doctor"
   ssh paseo@<vm> "sudo -n -u devbox devbox-workspace prune --apply"
   ```
5. **LAN rules on a `@oliexe/paseo-bots` bot** (e.g. a monitoring/SRE bot):
   `@oliexe/paseo-bots` creates its bot without LAN rules and `msb` fixes `--net-rule` at microVM creation. Open the **Sandbox** popover in the bot's workspace header to set narrow `IP/CIDR:proto:port` LAN rules and rebuild in place (preserving `SOUL`, `MEMORY.md`, routines, bot files, and sessions), or run from SSH:
   ```bash
   ssh paseo@<vm> "sudo -n -u devbox devbox-workspace ls"   # get <instance>
   ssh paseo@<vm> "sudo -n -u devbox devbox-workspace rebuild <instance> --lan-allow 10.20.53.10:tcp:9100"
   # Pass --clear-lan to revoke LAN access.
   ```
