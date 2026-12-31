#!/usr/bin/env python3
"""Narrow Ollama Cloud helper invoked via sudo -u ollama (zero-arg subcommands only)."""
import json
import re
import subprocess
import sys
import urllib.error
import urllib.request
from urllib.parse import urlsplit

BASE = "http://127.0.0.1:11434"
OLLAMA_BIN = "/usr/local/bin/ollama"
URL_RE = re.compile(r"https://[^\s\"'<>]+")
ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
ALLOWED_SIGNIN_HOSTS = {"ollama.com", "www.ollama.com"}


def die(msg: str, code: int = 2) -> None:
    sys.stderr.write(f"devbox-ollama: {msg}\n")
    raise SystemExit(code)


def fetch_status() -> dict:
    try:
        req = urllib.request.Request(f"{BASE}/api/me", data=b"", method="POST")
        with urllib.request.urlopen(req, timeout=5.0) as resp:
            me = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        if err.code in (401, 403):
            return {"signedIn": False, "name": "", "plan": ""}
        die(f"ollama /api/me returned HTTP {err.code}", 3)
    except Exception as err:
        die(f"failed to reach ollama daemon: {err}", 3)

    if not isinstance(me, dict) or not me.get("id"):
        return {"signedIn": False, "name": "", "plan": ""}
    return {"signedIn": True, "name": str(me.get("name") or ""), "plan": str(me.get("plan") or "")}


def run_ollama(subcmd: str) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            [OLLAMA_BIN, subcmd],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=15,
        )
    except (subprocess.TimeoutExpired, OSError) as err:
        die(f"ollama {subcmd} failed: {err}", 3)
        raise


def cmd_signin() -> None:
    res = run_ollama("signin")
    combined = ANSI_RE.sub("", f"{res.stdout or ''}\n{res.stderr or ''}")
    if "already signed in" in combined.lower():
        st = fetch_status()
        print(json.dumps({"status": "signed_in", "name": st["name"], "plan": st["plan"], "url": ""}))
        return
    for match in URL_RE.findall(combined):
        candidate = match.rstrip(".,;:)")
        parsed = urlsplit(candidate)
        if parsed.scheme == "https" and (parsed.hostname or "").lower() in ALLOWED_SIGNIN_HOSTS:
            print(json.dumps({"status": "pending", "url": candidate, "name": "", "plan": ""}))
            return
    err_line = (res.stderr or res.stdout or "").strip().splitlines()
    die(err_line[-1] if err_line else f"ollama signin exited {res.returncode} without a sign-in URL", 3)


def cmd_signout() -> None:
    res = run_ollama("signout")
    if res.returncode != 0 and "not signed in" not in f"{res.stdout or ''}\n{res.stderr or ''}".lower():
        err_line = (res.stderr or res.stdout or "").strip().splitlines()
        die(err_line[-1] if err_line else f"ollama signout exited {res.returncode}", 3)
    print(json.dumps({"signedIn": False}))


def main() -> None:
    if sys.argv[1:] == ["status"]:
        print(json.dumps(fetch_status()))
    elif sys.argv[1:] == ["signin"]:
        cmd_signin()
    elif sys.argv[1:] == ["signout"]:
        cmd_signout()
    else:
        die("usage: devbox-ollama <status|signin|signout>", 2)


if __name__ == "__main__":
    main()
