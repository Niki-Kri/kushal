"""Fictional demo only. A single transaction covers each input, outcome and replay."""

from datetime import datetime, timedelta
from hashlib import sha256
from uuid import uuid4
from zoneinfo import ZoneInfo

from ..core.exceptions import APIError, ErrorCode
from ..repositories.base import DemoRevision, FamilyScope, Replay, ReplayKey
from ..schemas import Family, Membership, ProfileGrant
from . import care
from .care import _get, _key, _rows, _utc


_ZONE = "Asia/Kolkata"
_COMMON = ["profile.read", "observation.read", "task.read", "environment.read",
           "timeline.read", "insight.read", "alert.read", "assistant.use"]
_GRANTS = {
    "remote_member": _COMMON + ["alert.acknowledge", "alert.assign"],
    "caregiver": _COMMON + ["routine.read", "task.complete", "observation.create",
                            "environment.create", "alert.resolve"],
}


def _event(tx, scope, pid, kind, rid, actor, stamp):
    eid = str(uuid4())
    tx.put(_key(scope, "timeline", eid, pid), dict(
        event_id=eid, family_id=scope.family_id, profile_id=pid, actor_id=actor,
        event_type=kind + "_recorded", reference_type=kind, referenced_id=rid,
        created_at=stamp, summary="Simulated record.",
    ), expected_token=None)


def _total(tx, scope, pid, actor, end, value, *, baby=False, history=False):
    # The simulator knows the complete coverage of each synthetic two-hour total.
    stamp = _utc(end)
    model = care.SleepMinutes if baby else care.ActivitySteps
    fields = model(observation_type="sleep_minutes" if baby else "activity_steps",
                   source="manual", occurred_at=stamp, unit="minutes" if baby else "steps",
                   value=value)
    oid = str(uuid4())
    data = fields.model_dump() | dict(
        family_id=scope.family_id, profile_id=pid, observation_id=oid,
        source="simulated", created_at=stamp, recorded_by=actor,
    )
    tx.put(_key(scope, "observation", oid, pid), data, expected_token=None)
    if not history:
        _event(tx, scope, pid, "observation", oid, actor, stamp)
    return {"type": "observation", "id": oid}


def _schedule(tx, scope, pid, assignee, due, *, active):
    rid = str(uuid4())
    local = due.astimezone(ZoneInfo(_ZONE))
    routine = care.Routine(
        family_id=scope.family_id, profile_id=pid, routine_id=rid, active=True,
        title="Simulated check-in", routine_type="check_in", timezone=_ZONE,
        weekdays=list(range(1, 8)), local_time=local.strftime("%H:%M"),
        assigned_user_id=assignee, grace_minutes=10,
    )
    start = due - timedelta(minutes=1)
    care._reconcile(tx, scope, routine, start, local.date())
    tx.put(_key(scope, "routine", rid, pid), routine.model_dump() | dict(
        starts_after=_utc(start), through=local.date().isoformat(), active=active,
    ), expected_token=None)
    return next(r for r in _rows(tx.list_records, scope, "task", profile_id=pid,
                                 start_at=_utc(due)) if r.data["routine_id"] == rid)


def _provision(tx, scope, pair, now, expires, previous=None):
    owner, caregiver = pair
    fid, sid = scope.family_id, scope.demo.session_id
    profiles = {"elderly": str(uuid4()), "baby": str(uuid4())}
    end = now.replace(second=0, microsecond=0)
    public = dict(family_id=fid, session_id=sid, revision=scope.demo.revision,
                  permitted_participants=list(pair), owner_user_id=owner, expires_at=expires)
    tx.put(_key(scope, "demo_session", sid), public | {"profiles": profiles, "end": _utc(end)},
           expected_token=previous)
    family = Family(family_id=fid, name="Fictional family", timezone=_ZONE, owner_user_id=owner)
    tx.put(_key(scope, "family", fid), family.model_dump(), expected_token=None)
    for user, role in zip(pair, _GRANTS, strict=True):
        member = Membership(
            family_id=fid, user_id=user, role=role, active=True, joined_at=_utc(now),
            profile_grants=[ProfileGrant(profile_id=p, permissions=_GRANTS[role])
                            for p in profiles.values()],
        )
        tx.put(_key(scope, "membership", user), member.model_dump(), expected_token=None)
    for kind, pid in profiles.items():
        baby = kind == "baby"
        profile = care._Profile(
            family_id=fid, profile_id=pid, profile_type=kind, timezone=_ZONE,
            display_name="Aarav" if baby else "Sunita", linked_user_id=None,
            guardians=[owner] if baby else [], consent_status="granted",
            sharing_limits=[], withheld={}, delegations={},
        )
        tx.put(_key(scope, "profile", pid, pid), profile.model_dump(), expected_token=None)
        for days in range(1, 9):
            prior = end - timedelta(days=days)
            _total(tx, scope, pid, caregiver, prior, (75 if baby else 1200) + days % 3,
                   baby=baby, history=True)
            if not baby:
                _total(tx, scope, pid, caregiver, prior - timedelta(hours=4),
                       1195 + days, history=True)
    _schedule(tx, scope, profiles["elderly"], caregiver, end + timedelta(hours=1), active=True)
    return public | {"can_simulate": True, "can_reset": True}


def _simulate(service, tx, scope, session, scenario, pid, now):
    caregiver = session["permitted_participants"][1]
    end = datetime.fromisoformat(session["end"])
    winter = scenario == "winter_routine_deviation"
    if scenario == "normal_routine":
        return [_total(tx, scope, pid, caregiver, end - timedelta(hours=4), 1200)]
    if scenario == "infant_care_routine":
        return [_total(tx, scope, pid, caregiver, end, 75, baby=True)]
    evidence = []
    if winter:
        evidence.append(_total(tx, scope, pid, caregiver, end, 300))
        reading = service.weather.simulated_reading(
            scope, pid, "indoor", {"temp_c": 12.0, "observed_at": _utc(end)}, now=now)
        rid = reading["reading_id"]
        reading.pop("freshness")
        tx.put(_key(scope, "environment", rid, pid), reading | {"created_at": _utc(now)},
               expected_token=None)
        _event(tx, scope, pid, "environment", rid, None, _utc(now))
        evidence.append({"type": "environment", "id": rid})
    else:
        end -= timedelta(hours=2)
    task = _schedule(tx, scope, pid, caregiver, end - timedelta(minutes=10), active=False)
    if service.mark_unconfirmed(scope, pid, task.key.record_id, transaction=tx):
        evidence.append({"type": "task", "id": task.key.record_id})
    window = care.Window(start=end - timedelta(hours=2), end=end)
    aid = service.persist_context_alert(scope, pid, window, transaction=tx,
                                        totals=care.simulated_totals(tx, scope, pid, now))
    if aid:
        evidence.append({"type": "alert", "id": aid})
    return evidence


def _check_evidence(service, tx, scope, access, refs):
    for ref in refs:
        kind = ref["type"]
        access.require(kind + ".read")
        row = _get(tx, _key(scope, kind, ref["id"], access.profile_id))
        if kind == "alert" and not service._alert_view(tx, scope, access, row):
            care._missing()
        if kind == "task" and not care._task_view(access, row.data):
            care._missing()


def _replay(tx, key, fingerprint):
    saved = tx.get_replay(key)
    if saved:
        if saved.fingerprint != fingerprint:
            raise APIError(ErrorCode.IDEMPOTENCY_CONFLICT)
        if saved.status is None:
            raise APIError(ErrorCode.IDEMPOTENCY_IN_PROGRESS)
        return saved.body


def _stale():
    raise APIError(ErrorCode.STALE_DEMO_REVISION)


def execute(service, actor, key, *, session_id=None, expected_revision=None, scenario=None):
    pair = service.demo_pair
    if not service.demo_enabled or not pair or actor.subject not in pair:
        care._deny()
    account = service._account(actor.subject)
    if not account.can_simulate or (scenario is None and
                                    (actor.subject != pair[0] or not account.can_reset)):
        care._deny()
    creating = session_id is None
    operation = ("createDemoSession" if creating else
                 "simulateScenario" if scenario else "resetDemoSession")
    fingerprint = sha256(f"{operation}:{expected_revision}:{scenario}".encode()).hexdigest()
    with service._transaction(actor) as tx:
        now = care._now()
        active = next(((s, m, d) for s, m, d in service._memberships(tx, actor)
                       if d and (creating or s.demo.session_id == session_id)), None)
        if creating:
            replay = ReplayKey(actor=actor.subject, operation=operation, key=key)
            saved = _replay(tx, replay, fingerprint)
            if saved:
                if not active or active[0].demo.session_id != saved["session_id"]:
                    if datetime.fromisoformat(saved["expires_at"]) <= now:
                        raise APIError(ErrorCode.DEMO_EXPIRED)
                    care._missing()
                if active[0].demo.revision != saved["revision"]:
                    _stale()
                return saved
            if active:
                raise APIError(ErrorCode.CONFLICT)
            scope = FamilyScope(family_id=str(uuid4()),
                                demo=DemoRevision(session_id=str(uuid4()), revision=1))
            result = _provision(tx, scope, pair, now, _utc(now + timedelta(days=1)))
        else:
            if not active:
                care._missing()
            scope, member, session = active
            if not scenario and session["owner_user_id"] != actor.subject:
                care._deny()
            current = scope.demo.revision
            prior = scope.model_copy(update={"demo": DemoRevision(
                session_id=session_id, revision=expected_revision)})
            replay = ReplayKey(actor=actor.subject, operation=operation, key=key,
                               target_id=session_id, scope=prior)
            if expected_revision != current:
                if scenario or expected_revision + 1 != current:
                    _stale()
                try:
                    saved = _replay(tx, replay, fingerprint)
                except care.WriteConflict:
                    _stale()
                if not saved or saved["revision"] != current:
                    _stale()
                return saved
            saved = _replay(tx, replay, fingerprint)
            if scenario:
                kind = "baby" if scenario == "infant_care_routine" else "elderly"
                pid = session["profiles"][kind]
                access = service._profile_access(tx, scope, member, actor, pid)
                access.require("profile.read")
                # A scenario represents a fixed synthetic period. A fresh key must
                # not double-count that period or manufacture a second alert.
                marker = _key(scope, "audit", "scenario-" + scenario)
                existing = tx.get(marker)
                if saved:
                    _check_evidence(service, tx, scope, access, saved["evidence"])
                    return saved
                if existing:
                    refs = existing.data["evidence"]
                else:
                    refs = _simulate(service, tx, scope, session, scenario, pid, now)
                    tx.put(marker, dict(event_id=marker.record_id, time=_utc(now),
                                        evidence=refs, actor_id=actor.subject), expected_token=None)
                _check_evidence(service, tx, scope, access, refs)
                result = dict(session_id=session_id, revision=current, scenario=scenario, evidence=refs)
            else:
                old = _get(tx, _key(scope, "demo_session", session_id))
                scope = FamilyScope(family_id=scope.family_id, demo=DemoRevision(
                    session_id=session_id, revision=current + 1))
                result = _provision(tx, scope, pair, now, session["expires_at"], old.token)
        care._audit(tx, scope, actor, operation, scope.demo.session_id)
        # Keep the creator decision beyond expiry to reject late creation retries.
        tx.put_replay(replay, Replay(fingerprint=fingerprint, expires_at=_utc(now + timedelta(days=2)),
                                     status=201 if creating else 200, body=result))
        return result
