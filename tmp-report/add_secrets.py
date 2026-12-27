#!/usr/bin/env python3
"""Upload encrypted action secrets to GitHub repo.

Usage: python3 add_secrets.py NAME VALUE [NAME VALUE ...]
GitHub token is extracted from the git remote URL (embedded PAT).
"""
import base64
import json
import re
import subprocess
import sys
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from nacl.public import PublicKey, SealedBox

REPO = "karo7050/crypto-scanner"


def get_gh_token() -> str:
    url = subprocess.check_output(
        ["git", "config", "--get", "remote.origin.url"], text=True
    ).strip()
    m = re.search(r"https://[^:]+:([^@]+)@", url)
    if not m:
        raise SystemExit("No PAT found in git remote URL")
    return m.group(1)


def gh_req(token: str, url: str, method: str = "GET", data: bytes | None = None):
    req = Request(url, method=method, data=data)
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("User-Agent", "MarketPlus-Setup/2.1")
    if data:
        req.add_header("Content-Type", "application/json")
    try:
        with urlopen(req, timeout=30) as r:
            body = r.read()
            return r.status, json.loads(body) if body else {}
    except HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def main() -> None:
    pairs = sys.argv[1:]
    if not pairs or len(pairs) % 2 != 0:
        raise SystemExit(__doc__)
    token = get_gh_token()

    status, pk = gh_req(
        token, f"https://api.github.com/repos/{REPO}/actions/secrets/public-key"
    )
    if status != 200:
        raise SystemExit(f"public-key failed: {status} {pk}")
    assert pk["key"] and pk["key_id"], pk  # NOTE: field is "key", not "public_key"
    sealed = SealedBox(PublicKey(base64.b64decode(pk["key"])))

    ok = True
    for i in range(0, len(pairs), 2):
        name, value = pairs[i], pairs[i + 1]
        encrypted = sealed.encrypt(value.encode())
        payload = json.dumps(
            {
                "encrypted_value": base64.b64encode(encrypted).decode(),
                "key_id": pk["key_id"],
            }
        ).encode()
        status, resp = gh_req(
            token,
            f"https://api.github.com/repos/{REPO}/actions/secrets/{name}",
            "PUT",
            payload,
        )
        print(f"{name}: HTTP {status} {'OK' if status in (201, 204) else resp}")
        if status not in (201, 204):
            ok = False
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
