"""Opt-in, read-only smoke check. Never log credentials, identifiers or response bodies."""

from getpass import getpass
from time import perf_counter
from urllib.parse import urlsplit

import httpx


def verify(client, tokens):
    def check(path, status=200, token=None):
        started = perf_counter()
        response = client.get(path, headers={"Authorization": "Bearer " + token} if token else {})
        if response.status_code != status:
            raise RuntimeError(f"Unexpected HTTP status {response.status_code}")
        print(f"HTTP {status} in {(perf_counter() - started) * 1000:.0f} ms")
        return response.json() if status == 200 else None

    if check("health") != {"status": "ready"}:
        raise RuntimeError("Readiness check failed")
    check("me", 401)
    owner, caregiver = [check("me", token=token) for token in tokens]
    if owner["user"]["user_id"] == caregiver["user"]["user_id"]:
        raise RuntimeError("Separate accounts required")
    demo = owner["active_demo"]
    other = caregiver["active_demo"]
    if (not demo or not other or not demo["can_reset"] or other["can_reset"]
            or any(demo[k] != other[k] for k in ("session_id", "revision", "family_id"))):
        raise RuntimeError("An active shared fictional session is required")
    for token in tokens:
        for resource in ("profiles", "alerts", "timeline"):
            result = check(f"families/{demo['family_id']}/{resource}", token=token)
            if not isinstance(result["items"], list):
                raise RuntimeError("Invalid collection response")
    print("Two-account read checks passed.")


if __name__ == "__main__":
    url = input("Approved HTTPS API base ending in /api/v1 > ").strip().rstrip("/")
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.path != "/api/v1"
            or parsed.username or parsed.password or parsed.query or parsed.fragment):
        raise SystemExit("Use the verified API base URL from your stack outputs.")
    credentials = [getpass(f"{role} temporary access token > ") for role in ("Owner", "Caregiver")]
    try:
        with httpx.Client(base_url=url + "/", follow_redirects=False, timeout=10) as client:
            verify(client, credentials)
    except (httpx.HTTPError, KeyError, ValueError, RuntimeError):
        raise SystemExit("Smoke check failed. Verify deployment, session and access.") from None
