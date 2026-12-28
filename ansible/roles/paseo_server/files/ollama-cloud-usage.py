#!/usr/bin/env python3
"""Read-only Ollama Cloud usage helper invoked via sudo by the Paseo plugin."""
import json
import sys
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:11434"
TIMEOUT = 4
USAGE_TIMEOUT = 2


def fetch_json(path: str, method: str = "GET", timeout: float = TIMEOUT):
    req = urllib.request.Request(f"{BASE}{path}", data=b"" if method == "POST" else None, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main() -> int:
    if len(sys.argv) > 1:
        sys.stderr.write("no arguments accepted\n")
        return 2
    try:
        me = fetch_json("/api/me", method="POST")
    except urllib.error.HTTPError as err:
        if err.code in (401, 403):
            print(json.dumps({"signedIn": False}))
            return 0
        sys.stderr.write(f"ollama /api/me HTTP {err.code}\n")
        return 1
    except Exception as err:
        sys.stderr.write(f"ollama /api/me failed: {err}\n")
        return 1

    if not isinstance(me, dict) or not me.get("id"):
        print(json.dumps({"signedIn": False}))
        return 0

    try:
        bal = fetch_json("/api/balance")
    except urllib.error.HTTPError as err:
        if err.code in (401, 403):
            print(json.dumps({"signedIn": False}))
            return 0
        sys.stderr.write(f"ollama /api/balance HTTP {err.code}\n")
        return 1
    except Exception as err:
        sys.stderr.write(f"ollama /api/balance failed: {err}\n")
        return 1

    requests_7d = None
    try:
        usage = fetch_json("/api/usage?range=7d", timeout=USAGE_TIMEOUT)
        if isinstance(usage, dict) and isinstance(usage.get("totals"), dict):
            rc = usage["totals"].get("request_count")
            if isinstance(rc, int) and rc >= 0:
                requests_7d = rc
    except Exception:
        pass

    included = bal.get("included") if isinstance(bal, dict) and isinstance(bal.get("included"), dict) else {}
    purchased = bal.get("purchased") if isinstance(bal, dict) and isinstance(bal.get("purchased"), dict) else {}
    period = included.get("period") if isinstance(included.get("period"), dict) else {}
    allowance = included.get("allowance_usd")
    balance = included.get("balance_usd")
    included_credits = None
    if isinstance(allowance, (int, float)) and allowance > 0 and isinstance(balance, (int, float)) and balance >= 0:
        included_credits = {
            "balance_usd": balance,
            "allowance_usd": allowance,
            "period_from": period.get("from") if isinstance(period.get("from"), str) else None,
            "resets_at": period.get("until") if isinstance(period.get("until"), str) else None,
        }

    out = {
        "signedIn": True,
        "accountId": str(me["id"]),
        "name": str(me.get("name") or "Ollama Cloud"),
        "plan": str(me["plan"]) if me.get("plan") else None,
        "session": included.get("session") if isinstance(included.get("session"), dict) else None,
        "weekly": included.get("weekly") if isinstance(included.get("weekly"), dict) else None,
        "includedCredits": included_credits,
        "balanceUsd": purchased.get("balance_usd") if isinstance(purchased.get("balance_usd"), (int, float)) else None,
        "requests7d": requests_7d,
    }
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
