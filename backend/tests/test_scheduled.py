"""Synthetic scheduling, persistence, retry and delivery checks."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest
from botocore.exceptions import EndpointConnectionError

from app.core.permissions import _OWN
from app.core.security import Principal
from app.jobs.scheduled_checks import lambda_handler, run_scheduled_checks
from app.repositories.base import FamilyScope, Query
from app.repositories.sqlite import SQLiteRepository
from app.services import care
from app.services.notifications import Destination, notify


@pytest.fixture
def schedule(database_path, monkeypatch):
    repo = SQLiteRepository(database_path)
    actor = Principal("fictional-rahul", frozenset(), 4102444800)
    service = care.CareService(repo, lambda _: None)
    scope = FamilyScope(family_id=str(uuid4()))
    fid, pid = scope.family_id, str(uuid4())
    now = datetime.now(UTC).replace(hour=12, minute=0, second=0, microsecond=0)
    clock = Mock(return_value=now)
    monkeypatch.setattr(care, "_now", clock)
    with repo.transaction() as tx:
        tx.put(care._key(scope, "family", fid), {"family_id": fid}, expected_token=None)
        tx.put(care._key(scope, "membership", actor.subject), dict(
            family_id=fid, user_id=actor.subject, role="parent", active=True,
            joined_at=care._utc(now), profile_grants=[dict(profile_id=pid, permissions=sorted(_OWN))],
        ), expected_token=None)
        tx.put(care._key(scope, "profile", pid, pid), dict(
            family_id=fid, profile_id=pid, display_name="Sunita", profile_type="elderly",
            timezone="Asia/Kolkata", consent_status="granted", linked_user_id=None,
            guardians=[actor.subject], sharing_limits=[], withheld={}, delegations={},
        ), expected_token=None)
    body = dict(title="Call", routine_type="check_in", timezone="Asia/Kolkata",
                local_time="01:30", weekdays=list(range(1, 8)), grace_minutes=10,
                assigned_user_id=None)
    service.create_routine(actor, fid, pid, body)
    return service, actor, scope, pid, body, clock, now


def test_midnight_grace_and_recovery(schedule):
    s, actor, scope, pid, _, clock, start = schedule
    clock.return_value = start + timedelta(hours=6, minutes=30)
    assert run_scheduled_checks(s).occurrences_created == 1
    clock.return_value = start + timedelta(hours=8, minutes=9)
    assert run_scheduled_checks(s).marked_unconfirmed == 0
    s.create_reading(actor, scope.family_id, pid, dict(
        observed_at=care._utc(clock()), location_scope="indoor", source="manual", temp_c=12))
    clock.return_value += timedelta(minutes=1)
    with patch.object(s, "persist_context_alert", side_effect=RuntimeError), pytest.raises(RuntimeError):
        run_scheduled_checks(s)
    with ThreadPoolExecutor(2) as pool:
        assert sum(x.marked_unconfirmed for x in pool.map(run_scheduled_checks, [s, s])) == 0
    alert, = s.list_alerts(actor, scope.family_id, Query())["items"]
    assert len(alert["reasons"]) == 2
    assert len(s.list_timeline(actor, scope.family_id, Query())["items"]) == 3


def test_paged_due_and_concurrent_sweeps(schedule):
    s, actor, scope, pid, body, clock, start = schedule
    for _ in range(100):
        s.create_routine(actor, scope.family_id, pid, body | {"routine_type": "reminder"})
    clock.return_value = start + timedelta(hours=9)
    assert run_scheduled_checks(s, subjects=[]).pending_checked == 0
    assert run_scheduled_checks(s).marked_unconfirmed == 101
    assert run_scheduled_checks(s).pending_checked == 0


def test_delivery_is_optional_and_claimed_once(schedule, monkeypatch):
    s, actor, scope, pid, _, clock, start = schedule
    clock.return_value = start + timedelta(hours=9)
    run_scheduled_checks(s)
    alert, = s.list_alerts(actor, scope.family_id, Query())["items"]
    args = s, scope, pid, alert["alert_id"]
    client = Mock()
    destination = Destination(actor.subject, "private-test-topic", "https://example.org")
    assert notify(*args, None, client) == "suppressed"
    with patch("app.services.notifications.datetime", wraps=datetime) as timer:
        timer.now.return_value = clock()
        client.publish.side_effect = EndpointConnectionError(endpoint_url="test")
        assert notify(*args, destination, client) == "failed"
        assert notify(*args, destination, client) == "suppressed"
    client.publish.assert_called_once()
    assert pid not in str(client.publish.call_args)
    assert s.get_alert(actor, scope.family_id, alert["alert_id"])["status"] == "new"


def test_no_http_trigger():
    with pytest.raises(ValueError):
        lambda_handler({"httpMethod": "POST"}, None)
