# AI Devbox

OpenTofu + Ansible to provision a **Proxmox VE** VM as a 24/7 **AI development hub** built around **Paseo** and **microsandbox (`msb`)**.

- **No real credentials inside agents.** Forge SSH keys, forge API tokens, and LLM provider keys stay in separate host accounts and are relayed or substituted outside the microVM.
- **One KVM microVM per workspace.** Every workspace gets its own Linux kernel, standalone Git clone, and Docker daemon.
- **Always-on VM, thin client laptop & mobile.** Everything runs 24/7 on the VM; Paseo Desktop connects over SSH (`127.0.0.1:6767`), with optional CIDR-restricted direct access (`paseo_server_direct_cidrs`) for Paseo Mobile over VPN.
- **Disposable by design.** No migration roles: `tofu destroy && tofu apply` + `ansible-playbook` rebuilds a clean Devbox from scratch.

---

## Architecture & Isolation

| Account / Zone | Role | Holds | Cannot access |
|---|---|---|---|
| **Laptop (Paseo Desktop)** | Thin client (UI / CLI) | Operator SSH key + Paseo password | Working clones, forge keys, KVM |
| **`paseo`** *(host)* | Paseo daemon + `paseo-msb` plugin | `PASEO_PASSWORD`, loopback microVM SSH key, narrow `sudo` for `devbox-workspace` | Forge keys/tokens, LLM keys, `/dev/kvm`, LAN (`nftables` drop), `devbox-workspace exec` |
| **`devbox`** *(host)* | Owns KVM microVMs (`msb`) & workspaces | `/dev/kvm`, `/etc/devbox/<forge>.token` (`0640`), optional `/etc/devbox/agy-auth` (`0640`), workspace clones | Forge SSH keys, LLM keys, Paseo DB/password |
| **`git-broker`** *(host)* | Loopback SSH Git relay (`127.0.0.1:2222`) | Forge machine-account SSH keys (`0700`) | Forge API tokens, microVMs, LLM keys |
| **`infer-gateway`** *(host)* | Loopback LiteLLM proxy (`127.0.0.1:4000`) | LLM / Ollama `:cloud` credentials (`0700`) | Forge keys, microVMs, Paseo |
| **`Worker` microVM** | Coding + Docker (`devbox/workspace:1`), optional LAN rules (`WORKER` / `LAN` badge) | Ephemeral 1-repo relay SSH key + optional placeholder `FORGE_TOKEN` (+ optional RFC1918 egress rules) | Real forge keys/tokens, LLM keys, Paseo `6767`, Pi bridge `6768`, bots relay `6769`, unapproved LAN targets, other repos over SSH |
| **`Full Access` microVM** | Manual project/scratch work + parallel delegation (`FULL` / `FULL · LAN` badge, UI-only) | Same as `Worker` + Paseo MCP `6767` & Pi tool bridge `6768` (single microVM trust boundary: all agents inside share Full Access; can spawn isolated Workers) | Real forge keys/tokens, LLM keys, `/projects:ro`, bots relay `6769`, creating `Full Access`/`Bot` workspaces |
| **`Bot` microVM** | 24/7 orchestrator / planner | Persistent `/workspace`, `/projects:ro` mirrors, Paseo MCP token | Git push keys, forge tokens, LLM keys, LAN, `PASEO_PASSWORD`, creating `Bot`/`Full Access` workspaces |

```text
Laptop (Paseo Desktop)
  └── ssh://paseo@<vm> (PermitOpen 127.0.0.1:6767 only + Paseo password)

Proxmox VE VM (Ubuntu, cpu_type = host → /dev/kvm)
├── paseo          paseo-server (127.0.0.1:6767) + plugin paseo-msb (fail-closed)
│                  /opt/paseo-bin/git (relays git inside microVMs) · /usr/local/bin/devbox-wrap
│                  /home/paseo/projects/ (mirrors) · /home/paseo/bot/ (bot anchor)
├── devbox         msb microVMs (loopback SSH 127.0.0.1:2300-2399, previews 2400-2499)
│                  ├── worker: public Internet, host:4000, host:2222, forge/API:443 (+ optional LAN rules)
│                  ├── full: same as worker + host:6767 (MCP) & host:6768 (Pi bridge), manual UI-only
│                  └── bot: public Internet, host:4000, host:6767 (MCP), host:6768, /projects:ro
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
│   ├── settings.json               Default Pi packages & model settings
│   └── verify-tools.sh             Build-time & live audit toolchain verification
└── ansible/
    ├── playbook.yml                Main provisioning playbook
    ├── audit.yml                   Read-only security & health audit
    ├── group_vars/all.yml.example  All configurable variables (models, forges, quotas, ports)
    ├── inventory/inventory.yml.example
    ├── templates/pi-models.json.j2 Shared Pi model catalog (host + read-only mount in guests)
    └── roles/
        ├── base/hardening          system_timezone, essential_packages, security_hardening, firewall
        ├── users & egress          dev_user, sandbox_user, dev_egress (nftables for `paseo`)
        ├── inference               uv, ollama, inference_gateway (LiteLLM)
        ├── git_broker              Loopback SSH Git/LFS relay + forge host/API declarations
        ├── devbox                  `msb` runtime, `devbox-workspace`, `devbox-idle-stop` timer
        ├── workspace_image         Buildah image builder + daily refresh timer
        ├── paseo_server            Paseo daemon, `paseo-msb` plugin, `devbox-wrap`, `devbox-import`
        └── audit                   Live probes for egress, listeners, hardening, and plugin state
```

---

## Quickstart

### Prerequisites

- A **Proxmox VE** host with an API token and a datastore with `snippets` enabled.
- **OpenTofu** and **Ansible** (`ansible-galaxy collection install -r ansible/requirements.yml`).
- An **ssh-agent** loaded with your operator SSH key.
- A Git forge (e.g. Forgejo, GitHub) with a machine-account SSH key and optional API token (`write:repository`; for GitHub API access, add `api_hosts: [api.github.com]` on the `github.com` forge entry).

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

If using Ollama `:cloud` models, open the sign-in URL exported by the play:

```bash
cat ansible/output/ollama-signin-url.txt
```

If `antigravity` is enabled in `devbox_agents`, sign in once using the command exported in `ansible/output/devbox-agy-login.txt`:

```bash
ssh -t ubuntu@<vm> sudo devbox-agy-login
```

### Targeted Updates & Rebuild

```bash
# Fast targeted updates
ansible-playbook -i inventory/inventory.yml playbook.yml --tags paseo
ansible-playbook -i inventory/inventory.yml playbook.yml --tags devbox
ansible-playbook -i inventory/inventory.yml playbook.yml --tags image -e workspace_image_mode=always

# Full rebuild from scratch
cd iac && tofu destroy -auto-approve && tofu apply -auto-approve
cd ../ansible && ansible-playbook -i inventory/inventory.yml playbook.yml && ansible-playbook -i inventory/inventory.yml audit.yml
```

`devbox-image-refresh.timer` also refreshes `devbox/workspace:1` daily at `04:00` for newly created sandboxes.

---

## Using Paseo + `paseo-msb`

1. **Connect Paseo Desktop / Mobile**:
   - **Desktop** (**Settings → Add host → Remote SSH**): `ssh://paseo@<vm-ip>` + password from `ansible/output/paseo-password.txt` (generated once, `0600`, gitignored).
   - **Mobile over VPN/LAN** (optional): set `paseo_server_direct_cidrs` in `all.yml` to your VPN/LAN IPv4 CIDRs (apply with `--tags firewall,devbox,paseo`), then use **Add host → Direct connection** (`<vm-ip>`, port `6767`, SSL off) + the same password.
2. **Manage projects** from the **Projects** screen in the sidebar, via a Bot (`devbox_import_project` / `devbox_sync_projects`), or over SSH:
   ```bash
   ssh paseo@<vm> "devbox-import --forge forgejo --repo Owner/name"
   ssh paseo@<vm> "devbox-import --url https://github.com/owner/repo.git"
   ssh paseo@<vm> "devbox-import --sync [forge/Owner/name]"
   ```
3. **Create workspaces** (bounded by available SSH ports, host free disk `>= 15 GiB`, and free RAM `>= 2 GiB`; idle workers auto-stop after `devbox_workspace_idle_stop_hours`, default `4`h):
   - **Profiles** (toolbar icon picker; sidebar badges `WORKER`, `LAN`, `FULL`, `FULL · LAN`, `BOT`, `HOST`):
     - **`Worker`**: standalone Git clone + Docker microVM, no Paseo control. Optional RFC1918 LAN access via the always-available **LAN** control (empty = no LAN by default; `Off` / `Private` presets or custom IP/CIDR rules).
     - **`Full Access`** (UI-only): same project RW / scratch + Docker + optional LAN microVM as a Worker, plus Paseo orchestration tools (`devbox_create_workspace`, `devbox_sync_projects`, `devbox_import_project`) to work directly, spawn subagents in the same workspace (guided by prompt; all agents inside a `Full Access` microVM share that trust boundary), or parallelize across strictly isolated Worker microVMs (no `/projects:ro`, no `paseo-bots` relay, cannot be created by agents).
     - **`Bot`** (UI-only): persistent `/workspace`, read-only `/projects:ro`, and Paseo MCP tools (`devbox_import_project`, `devbox_sync_projects`, `devbox_create_workspace`) to orchestrate worker microVMs 24/7 (cannot create Bot/Full Access workspaces; attached child spawns into Bot workspaces are blocked, with the same Paseo `detached: true` parent-label caveat). When a Bot or Full Access agent calls `devbox_create_workspace` without `lanAllow`, it auto-approves; passing `lanAllow` + `reason` triggers an in-chat approval card where you can edit, approve, or deny the rules. The dedicated `/home/paseo/bot` project (`paseo_native_bot_enabled`) and the optional `@oliexe/paseo-bots` plugin (`paseo_bots_plugin_enabled`, relay on `127.0.0.1:6769`) are independently toggleable in `all.yml`.
   - **Branches**: use the pencil button to name a **Branch off** branch, **Check out** to keep an existing branch name, or **Project directory** to inherit the mirror's branch on the latest forge commit.
   - **HTTP previews**: open the **Preview** panel (globe icon) on a Worker or Full Access workspace to forward a microVM port to `127.0.0.1:2400-2499` and view it in Paseo Desktop's Browser tab. Stop previews when finished (active tunnels keep the workspace out of idle auto-stop).
   - **Coding agents & plugins**: `devbox_agents` selects the agents installed on host + microVMs (`pi`, `antigravity`). Optional UI-only Paseo plugins can be listed in `paseo_extra_plugins` (unsandboxed on host; only add sandbox-neutral plugins).
   - **Interactive Pi**: `rpiv-ask-user-question` is enabled by default for human sessions (toggleable in the composer) and always disabled on agent-spawned agents.
   - **Archiving**: archiving stops the microVM, revokes its relay key, and keeps up to `devbox_workspace_max_archived` (default `40`) restorable archives. If host free disk drops below `devbox_workspace_min_free_disk_gb` at creation time, the oldest archives are evicted automatically down to `devbox_workspace_min_archived` (default `4`).
4. **Manual inspection / maintenance**:
   ```bash
   ssh paseo@<vm> "sudo -n -u devbox devbox-workspace ls"
   ssh paseo@<vm> "sudo -n -u devbox devbox-workspace doctor"
   ssh paseo@<vm> "sudo -n -u devbox devbox-workspace prune --apply"
   ```
