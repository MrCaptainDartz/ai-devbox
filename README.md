# AI Devbox

OpenTofu + Ansible to provision a **Proxmox VE** VM as an always-on **AI development hub** built around **Paseo** and **microsandbox (`msb`)**.

- **One KVM microVM per workspace** — isolated Linux kernel, Git clone, and Docker daemon.
- **No forge or LLM API keys inside microVMs** — SSH keys, `$FORGE_TOKEN`, custom API secrets, and LiteLLM/Ollama keys stay in separate host accounts and are relayed or substituted outside KVM. *(Optional subscription CLIs — `antigravity` OAuth and `mistral-vibe` OIDC — share their user session into microVMs.)*
- **Deploy once, live in Paseo** — Ansible handles initial provisioning & security boundaries; day-to-day administration lives in Paseo's **Devbox** screen.

---

## Architecture & Isolation

The hard security boundary is **microVM → host** (KVM + per-workspace `msb` network rules + host-side secret substitution). On the host, dedicated accounts separate credentials from `/dev/kvm`, and `nftables` restricts outbound egress per UID (`paseo`, `infer-gateway`, `ollama`). `paseo` (and `paseo_extra_plugins`) is part of the **operator trust boundary**.

| Account / Zone | Holds | Cannot access |
|---|---|---|
| **`paseo`** *(host)* | Paseo daemon + `paseo-msb`, loopback VM SSH key, optional Vibe OIDC/keyring (`127.0.0.1:6770`), narrow `sudo` (`devbox-workspace` without `exec`, `devbox-gateway`, `devbox-ollama`, `devbox-host-ctl`) | Raw forge/LLM/API secrets, `/dev/kvm`, direct host LAN (`nftables` drop) |
| **`devbox`** *(host)* | `/dev/kvm`, `/var/lib/devbox/secrets/` (`0700`: custom secrets, forge tokens, optional `agy-auth`), workspace clones | Forge SSH keys, LiteLLM/Ollama keys, Paseo DB/password |
| **`git-broker`** *(host)* | Loopback SSH Git/LFS relay (`127.0.0.1:2222`), forge SSH keys (`0700`) | Forge API tokens, microVMs, LLM keys |
| **`infer-gateway`** *(host)* | Loopback LiteLLM proxy (`127.0.0.1:4000`), external LLM keys (`0700`) | Forge keys, microVMs, Paseo, undeclared LAN |
| **`ollama`** *(host, opt.)* | Loopback Ollama (`127.0.0.1:11434`) for `:cloud` models (`0700`) | Forge keys, microVMs, Paseo, any LAN |
| **`Worker` microVM** | Standalone clone (or scratch) + Docker, 1-repo relay key, opt-in LAN / secrets | Real forge/LLM/API keys, Paseo MCP, unapproved LAN, other repos |
| **`Full Access` microVM** | Same as `Worker` + Paseo MCP (`6767`) & Pi bridge (`6768`), UI-only | Real keys, `/projects:ro`, bots relay (`6769`), creating `Full Access`/`Bot` |
| **`Bot` microVM** | 24/7 persistent `/workspace`, `/projects:ro`, Paseo MCP, UI-only | Git push keys, Docker, real keys, unapproved LAN |

---

## Quickstart

**Prerequisites:** Proxmox VE host (API token + datastore with `snippets`), OpenTofu, Ansible (`ansible-galaxy collection install -r ansible/requirements.yml`), loaded `ssh-agent`.

```bash
cp iac/terraform.tfvars.example iac/terraform.tfvars
cp ansible/inventory/inventory.yml.example ansible/inventory/inventory.yml
cp ansible/group_vars/all.yml.example ansible/group_vars/all.yml

cd iac && tofu init && tofu apply
cd ../ansible
ansible-playbook -i inventory/inventory.yml playbook.yml
ansible-playbook -i inventory/inventory.yml audit.yml
```

### Connect Paseo

- **Desktop (Remote SSH):** `ssh://paseo@<vm-ip>` + password in `ansible/output/paseo-password.txt`.
- **Mobile over VPN/LAN (optional):** set `paseo_server_direct_cidrs` in `all.yml` (`--tags firewall,devbox,paseo`), then connect directly to `<vm-ip>:6767` with the same password.

### Targeted Ansible Updates

```bash
ansible-playbook -i inventory/inventory.yml playbook.yml --tags firewall
ansible-playbook -i inventory/inventory.yml playbook.yml --tags devbox
ansible-playbook -i inventory/inventory.yml playbook.yml --tags paseo
ansible-playbook -i inventory/inventory.yml playbook.yml --tags image -e workspace_image_mode=always
```

---

## Day-1 (Ansible) vs Day-2 (Paseo UI)

- **Ansible (re-run to change):** `nftables` & direct access CIDRs (`paseo_server_direct_cidrs`, `devbox_workspace_forward_direct_cidrs`, `inference_gateway_allowed_lan_bases`, `devbox_workspace_lan_enabled`), custom root CAs (`system_ca_certs`), admin SSH keys (`dev_ssh_keys`), pinned runtime versions (`msb`, `LiteLLM`, `Node`), disk/capacity limits, and `image/workspace/Dockerfile`. All 3 agents (`pi`, `antigravity`, `mistral-vibe`) are installed by default.
- **Optional upsert kickstart:** declaring `git_broker_forges`, `inference_gateway_models`, `devbox_workspace_secrets`, `ansible/files/skills/<name>/`, or Day-2 defaults (`devbox_git_user_*`, `devbox_workspace_idle_stop_minutes`, `devbox_workspace_memory_mb`, `pi_default_thinking_level`) in `all.yml` inserts/updates declared entries **without deleting items created in Paseo**. Leave them empty/commented in `all.yml` to manage everything from the UI.

### Devbox Screen in Paseo

| Tab | What it manages |
|---|---|
| **Projects** | Import Git repos (declared forges or public HTTPS), sync mirrors (`Sync all`), delete local clones. |
| **Forges** | Add Git forges (live SSH host-key scan + ECDSA P-384 keygen in `git-broker`), rotate SSH keys / `$FORGE_TOKEN`, delete unused forges. |
| **Secrets** | Add, rotate, or delete write-only host-proxied API secrets (`msb --secret`, substituted outside KVM; opt-in per workspace). |
| **Agents** | Sign in/out of Antigravity, Mistral Vibe (auto-refreshed every 5 min), and Ollama Cloud; add/edit/delete LiteLLM Gateway / Pi models (`ollama.com` catalog or external endpoints). Enable/disable providers in Paseo **Settings → Providers**. |
| **Skills** | Add, edit, import (public GitHub or configured SSH forges), or delete global Worker skills mounted read-only at `/root/.agents/skills` (Pi, Antigravity, Mistral Vibe). |
| **Health** | Host RAM/CPU/disks, pending kernel reboot notice, systemd services & brokers, 24h secret-violation count, Top 3 RAM (with **Sleep**) & Disk, **Update / Rebuild** (bots or all workspaces), **Purge archives**, **Refresh image**, and **Reboot**. |
| **Settings** | Default Git author, Worker idle auto-sleep timeout (`0` = off), default Worker RAM preset, and Pi default thinking level. |

---

## Workspaces

- **Network policy** *(in **New workspace** and the **Sandbox** header popover)*:
  - **Internet:** `Allow` (full) · `Inference` (cloud agent endpoints + local gateway only) · `Deny` (offline; local gateway only).
  - **LAN:** `Deny` · `Private` · custom RFC1918 `IP/CIDR[:proto[:port]]`.
  - **Forge:** toggle off on declared forge repos to block `git-broker` + forge hosts and omit `$FORGE_TOKEN` / SSH keys.
  - **API secrets:** opt-in per workspace; auto-opens `allow@<host>:tcp:<port>` (private targets respect `devbox_workspace_lan_enabled`). Requests from Bots / Full Access agents with `lanAllow` or `secrets` require operator approval in chat.
- **Sandbox popover:** **Sleep / Wake**, **Keep alive** (skips idle auto-sleep), **Rebuild** in place (preserves `/workspace` and agent sessions, resets OS packages/Docker/terminals outside `/workspace`, leaves Workers sleeping and keeps Bots running), plus live RAM and network edits.
- **Port forwarding:** use **Ports** in the workspace header (`127.0.0.1:2400-2499`). Set `devbox_workspace_forward_direct_cidrs` in `all.yml` for direct desktop HTTPS (`https://<vm-ip>:<port>`) and trust `ansible/output/devbox-forward-ca.crt` once.

---

## Repository Layout & CLI Maintenance

```text
iac/              OpenTofu config for Proxmox VE (40 GiB OS + 120 GiB XFS reflink disk)
image/workspace/  OCI image `devbox/workspace:1` (Debian, Pi, Antigravity, Mistral Vibe, Docker, toolchain)
ansible/          playbook.yml, audit.yml, group_vars/all.yml.example, roles/*
```

```bash
ssh paseo@<vm> "sudo -n -u devbox devbox-workspace ls"          # --json for full details
ssh paseo@<vm> "sudo -n -u devbox devbox-workspace doctor"
ssh paseo@<vm> "sudo -n -u devbox devbox-workspace prune --apply"
```
