"""python-keyring backend delegating Mistral Vibe OIDC tokens to the host keyring service."""
import json
import os
import urllib.error
import urllib.request

from keyring.backend import KeyringBackend

_TARGET = ("ai.mistral.vibe.oidc", "cli-oidc:v1:tokens")
_CONFIG_FILE = "/run/devbox-vibe-keyring.json"
_TIMEOUT = 5


def _request(method: str, body: bytes | None = None) -> bytes | None:
    port, token = os.environ.get("DEVBOX_VIBE_KEYRING_PORT", "6770"), ""
    try:
        with open(_CONFIG_FILE, "r", encoding="utf-8") as fh:
            cfg = json.load(fh)
        if isinstance(cfg, dict):
            port = str(cfg.get("port") or port)
            token = cfg.get("token", "").strip() if isinstance(cfg.get("token"), str) else ""
    except (OSError, ValueError):
        pass
    if not token:
        return None
    headers = {"Authorization": f"Bearer {token}"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"http://host.microsandbox.internal:{port}/oidc", data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
            return resp.read()
    except urllib.error.HTTPError as err:
        # 404 = not signed in yet; 409 = another workspace already stored a newer rotated token.
        if (method == "GET" and err.code == 404) or (method == "PUT" and err.code == 409):
            return None
        raise


class DevboxVibeKeyring(KeyringBackend):
    priority = 10

    def get_password(self, service: str, username: str) -> str | None:
        if (service, username) != _TARGET:
            return None
        data = _request("GET")
        return data.decode("utf-8") if data is not None else None

    def set_password(self, service: str, username: str, password: str) -> None:
        if (service, username) == _TARGET:
            _request("PUT", password.encode("utf-8"))

    def delete_password(self, service: str, username: str) -> None:
        # Host session logout is intentionally host-only (`sudo devbox-vibe-login`).
        return
