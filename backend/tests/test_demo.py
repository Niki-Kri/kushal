"""Two independently signed fictional identities through the FastAPI boundary."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import pytest
import yaml
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator

from app import main
from app.config import Settings
from app.core.security import issue_local_token
from app.services import care
from app.services.demo import execute
from scripts.smoke import verify


@pytest.fixture
def api(database_path, monkeypatch):
    settings = Settings(sqlite_path=database_path, demo_enabled=True)
    monkeypatch.setattr(main, "get_settings", lambda: settings)
    with TestClient(main.create_app()) as client:
        yield client


def headers(name="rahul", key=None, rev=None):
    result = {"Authorization": "Bearer " + issue_local_token("fictional-" + name)}
    if key:
        result["Idempotency-Key"] = key
    if rev:
        result["X-Demo-Revision"] = str(rev)
    return result


URL = "/api/v1/demo/sessions"
CONTRACT = yaml.safe_load((Path(__file__).parents[2] / "docs/openapi.yaml").read_text(encoding="utf8"))


def checked(response, model, status=200):
    assert response.status_code == status, response.text
    result = response.json()
    schema = {"components": CONTRACT["components"], "$ref": "#/components/schemas/" + model}
    Draft202012Validator(schema).validate(result)
    return result


def test_contract(api):
    actual = api.app.openapi()
    def operations(spec, prefix):
        return {(p.removeprefix(prefix), method): op["operationId"]
                for p, path in spec["paths"].items() for method, op in path.items()
                if method in ("get", "post", "patch", "delete")}
    assert operations(actual, "/api/v1") == operations(CONTRACT, "")
    assert api.get("/api/v1/health").status_code == 200
    assert api.get("/api/v1/me").status_code == 401
    assert api.get("/api/v1/me", headers={"Authorization": "Bearer invalid"}).status_code == 401
    assert api.post(URL, headers=headers("meera", "a")).status_code == 403
    assert api.post(URL, headers=headers()).status_code == 400
    assert api.post(URL, headers=headers(key="a"), json={}).status_code == 422


def test_two_accounts(api):
    start = headers(key="create")
    demo = checked(api.post(URL, headers=start), "DemoSession", 201)
    assert api.post(URL, headers=start).json() == demo
    assert api.post(URL, headers=headers(key="other")).status_code == 409
    me = checked(api.get("/api/v1/me", headers=headers("meera")), "Me")
    assert me["active_demo"]["session_id"] == demo["session_id"]
    assert not me["active_demo"]["can_reset"]
    path = URL + "/" + demo["session_id"]
    family = "/api/v1/families/" + demo["family_id"]
    args = dict(headers=headers("meera", "simulate"),
                json={"scenario": "winter_routine_deviation", "expected_revision": 1})
    sim = checked(api.post(path + "/simulate", **args), "SimulationResult")
    assert api.post(path + "/simulate", **args).json() == sim
    changed = args | {"json": args["json"] | {"scenario": "normal_routine"}}
    assert api.post(path + "/simulate", **changed).status_code == 409
    alert, = api.get(family + "/alerts", headers=headers()).json()["items"]
    assert len(alert["reasons"]) == 3
    pid = alert["profile_id"]
    insights = checked(api.get(family + "/profiles/" + pid + "/insights", headers=headers()), "Insights")
    assert insights["items"][0]["flags"] == ["LOW_RECORDED_ACTIVITY"]
    body = {"message": "Was the check-in confirmed?", "profile_id": pid}
    url = family + "/assistant/messages"
    answer = checked(api.post(url, headers=headers(), json=body), "AssistantResponse")
    assert answer["source"] == "local_fallback" and answer["references"]
    assert api.post(url, headers=headers(), json=body | {"profile_id": str(uuid4())}).status_code == 404
    assert api.post(url.replace(demo["family_id"], str(uuid4())), headers=headers(),
                    json=body).status_code == 404
    action = family + "/alerts/" + alert["alert_id"] + "/actions"
    for version, (name, op, fields) in enumerate([
        ("rahul", "acknowledge", {}), ("rahul", "assign", {"assigned_user_id": "fictional-meera"}),
        ("meera", "resolve", {"note": "Confirmed by a fictional call."}),
    ], 1):
        mutation = {"action": op, "expected_version": version} | fields
        result = checked(api.post(action, headers=headers(name, rev=1), json=mutation), "AlertDetail")
        assert result["version"] == version + 1
    assert result["status"] == "resolved"
    assert api.get(family + "/timeline", headers=headers()).json()["items"]
    reset = dict(headers=headers(key="reset"), json={"expected_revision": 1})
    assert api.post(path + "/reset", headers=headers("meera", "bad"), json=reset["json"]).status_code == 403
    updated = checked(api.post(path + "/reset", **reset), "DemoSession")
    assert updated["expires_at"] == demo["expires_at"] and updated["revision"] == 2
    assert api.post(path + "/reset", **reset).json() == updated
    assert api.post(URL, headers=start).json()["error"]["code"] == "STALE_DEMO_REVISION"
    assert api.post(path + "/simulate", **args).status_code == 409
    assert api.get(family + "/alerts", headers=headers()).json()["items"] == []
    assert api.post(url, headers=headers(), json=body).status_code == 404
    assert api.post(path + "/reset", headers=headers(key="again"),
                    json={"expected_revision": 2}).status_code == 200
    assert api.post(path + "/reset", **reset).status_code == 409


def test_concurrent_creation_and_expiry(api):
    service = api.app.state.care_service
    actor = care.Principal("fictional-rahul", frozenset(), 4102444800)
    with ThreadPoolExecutor(2) as pool:
        first, other = pool.map(lambda _: execute(service, actor, "same"), range(2))
    assert first == other
    future = datetime.now(UTC) + timedelta(hours=25)
    with patch("app.repositories.sqlite._now", return_value=future.isoformat()), patch.object(
            care, "_now", return_value=future):
        assert service.get_current_account(actor).active_demo is None
        assert api.post(URL, headers=headers(key="same")).status_code == 403


def test_smoke_and_expired_token(api):
    with patch("app.core.security.time", return_value=1):
        expired = headers()
    assert api.get("/api/v1/me", headers=expired).status_code == 401
    api.post(URL, headers=headers(key="start"))
    api.base_url = "http://testserver/api/v1/"
    verify(api, [issue_local_token(s) for s in api.app.state.care_service.demo_pair])


def test_completion_and_revocation(api):
    service = api.app.state.care_service
    owner, caregiver = [care.Principal(s, frozenset(), 4102444800) for s in service.demo_pair]
    created = execute(service, owner, "start")
    fid = created["family_id"]
    args = dict(session_id=created["session_id"], expected_revision=1,
                scenario="winter_routine_deviation")
    result = execute(service, caregiver, "simulation", **args)
    tid = next(r["id"] for r in result["evidence"] if r["type"] == "task")
    def complete(_):
        return service.complete_task(caregiver, fid, tid, {"expected_version": 2},
                                     idempotency_key="complete", revision=1)
    with ThreadPoolExecutor(2) as pool:
        a, b = pool.map(complete, range(2))
    assert a == b and a["version"] == 3 and len(a["history"]) == 2
    with service.repository.transaction() as tx:
        scope, _, _ = next(service._memberships(tx, caregiver))
        row = care._get(tx, care._key(scope, "profile", a["profile_id"], a["profile_id"]))
        tx.put(row.key, row.data | {"consent_status": "revoked"}, expected_token=row.token)
    with pytest.raises(care.APIError):
        execute(service, caregiver, "simulation", **args)
    with pytest.raises(care.APIError):
        complete(None)
    assert service.list_alerts(owner, fid, care.Query())["items"] == []
    with service.repository.transaction() as tx:
        row = care._get(tx, care._key(scope, "membership", caregiver.subject))
        tx.put(row.key, row.data | {"active": False}, expected_token=row.token)
    assert service.get_current_account(caregiver).active_demo is None
    with pytest.raises(care.APIError):
        execute(service, caregiver, "simulation", **args)
