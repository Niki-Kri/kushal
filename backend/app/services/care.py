"""Transactional account, family, care and alert services for API v1.

Account provisioning is a trusted server dependency. Never populate Account or
ProfileAuthority from request data. Only public projections leave this service.
"""

import hashlib
import json
import logging
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, timedelta
from time import time
from typing import Annotated, Literal, Never
from uuid import uuid4
from zoneinfo import ZoneInfo

from cryptography.fernet import Fernet, InvalidToken
from pydantic import Field, StringConstraints, TypeAdapter, ValidationError, field_validator

from ..core.exceptions import APIError, ErrorCode
from ..core.permissions import ProfileAccess, ProfilePolicy, require_admin, require_membership
from ..core.security import Principal
from ..intelligence.baselines import Window, WindowTotal
from ..intelligence.context import ContextRules, evaluate_context
from ..intelligence.explanations import explain_context
from ..repositories.base import (
    Document, FamilyScope, Query, Record, RecordKey, Replay, ReplayKey, Repository, RepositoryError,
    Transaction, WriteConflict,
)
from ..schemas import (
    APIModel, AlertStatus, Consent, DemoSummary, Family, Instant, Me, Membership, NonBlank,
    ObservationType, Permission, Permissions, ProfileGrant, ProfileType, ResourceId,
    SharingLimit, Subject, Timezone, User,
)
from .weather import EnvironmentReading, LocationScope, WeatherService

_LOG = logging.getLogger(__name__)


@contextmanager
def _restoration_attempt(action: str) -> Iterator[None]:
    """Report negative outcomes outside the rolled-back database transaction."""
    try:
        yield
    except APIError as exc:
        _LOG.warning("restoration action=%s outcome=%s", action, exc.code.name)
        raise


@dataclass(frozen=True, slots=True)
class ProfileAuthority:
    """Verified provisioning decision for this specific creation request."""

    linked_user_id: Subject | None
    guardians: tuple[Subject, ...]
    initial_grants: tuple[Permission, ...]
    consent: Consent


@dataclass(frozen=True, slots=True)
class Account:
    user: User
    can_create_family: bool = False
    can_simulate: bool = False
    can_reset: bool = False
    eligible_families: frozenset[str] = frozenset()
    # Management authority is independent of the administrator's care rights.
    grant_authority: dict[tuple[str, str], frozenset[Permission]] = field(default_factory=dict)


class _Profile(ProfilePolicy):
    display_name: NonBlank
    profile_type: ProfileType
    timezone: Timezone
    contact: NonBlank | None = None


class _ManualObservation(APIModel):
    occurred_at: Instant
    source: Literal["manual"]


class ActivitySteps(_ManualObservation):
    observation_type: Literal["activity_steps"]
    value: int = Field(ge=0)
    unit: Literal["steps"]


class SleepMinutes(_ManualObservation):
    observation_type: Literal["sleep_minutes"]
    value: int = Field(ge=0)
    unit: Literal["minutes"]


class FeedingMl(_ManualObservation):
    observation_type: Literal["feeding_ml"]
    value: float = Field(gt=0, allow_inf_nan=False)
    unit: Literal["ml"]


class RecordedEvent(_ManualObservation):
    observation_type: Literal["check_in", "feeding_event", "diaper_change"]
    value: Literal[True]
    unit: None

    @field_validator("value", mode="before")
    @classmethod
    def require_true(cls, value):
        if value is not True:
            raise ValueError("An event requires true")
        return value


class CaregiverNote(_ManualObservation):
    observation_type: Literal["caregiver_note"]
    value: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    unit: None


ObservationCreate = Annotated[
    ActivitySteps | SleepMinutes | FeedingMl | RecordedEvent | CaregiverNote,
    Field(discriminator="observation_type"),
]
_OBSERVATION = TypeAdapter(ObservationCreate)
_INSTANT = TypeAdapter(Instant)
_PROFILE_TYPES = {
    "activity_steps": "elderly", "check_in": "elderly",
    "feeding_ml": "baby", "feeding_event": "baby", "diaper_change": "baby",
}


def _instant_key(value: Instant) -> str:
    # Preserve sub-microsecond precision and compare equivalent UTC fractions equally.
    raw = _INSTANT.validate_python(value)[:-1].upper()
    return raw.rstrip("0").rstrip(".") if "." in raw else raw


def _check_window(start_at, end_at):
    start = _instant_key(start_at) if start_at is not None else None
    end = _instant_key(end_at) if end_at is not None else None
    if start is not None and end is not None and start >= end:
        _invalid()


def _history_key(stamp, rid):
    # A separator below '.' sorts whole seconds before their fractional parts.
    return _instant_key(stamp) + "!" + rid


class RoutineCreate(APIModel):
    routine_type: NonBlank
    title: NonBlank
    local_time: str = Field(pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
    weekdays: list[Annotated[int, Field(ge=1, le=7)]] = Field(
        min_length=1, max_length=7, json_schema_extra={"uniqueItems": True}
    )
    timezone: Timezone
    grace_minutes: int = Field(ge=0)
    assigned_user_id: Subject | None

    @field_validator("weekdays")
    @classmethod
    def unique_days(cls, days: list[int]) -> list[int]:
        if len(set(days)) != len(days):
            raise ValueError("Duplicate weekday")
        return days


class Routine(RoutineCreate):
    family_id: ResourceId
    profile_id: ResourceId
    routine_id: ResourceId
    active: bool


def _now() -> datetime:
    return datetime.now(UTC)


def _routine(data: Document) -> Routine:
    return Routine.model_validate({k: data[k] for k in Routine.model_fields})


def _slots(routine: Routine, after: datetime, through: date) -> Iterator[datetime]:
    """One occurrence per ISO weekday. Skip DST gaps, use the first fold."""
    zone = ZoneInfo(routine.timezone)
    day = after.astimezone(zone).date()
    hour, minute = map(int, routine.local_time.split(":"))
    while day <= through:
        if day.isoweekday() in routine.weekdays:
            local = datetime(day.year, day.month, day.day, hour, minute, tzinfo=zone)
            due = local.astimezone(UTC)
            if due > after and due.astimezone(zone) == local:
                yield due
        if day == through:
            break
        day += timedelta(days=1)


def _reconcile(tx, scope, routine, after, through, *, editing=False):
    """Materialize a bounded window and preserve every equivalent snapshot."""
    pid = routine.profile_id
    wanted = set(_slots(routine, after, through)) if routine.active else set()
    snapshot = {
        "routine_summary": {"title": routine.title, "routine_type": routine.routine_type},
        "assigned_user_id": routine.assigned_user_id,
        "grace_minutes": routine.grace_minutes,
    }
    for row in _rows(tx.list_records, scope, "task", profile_id=pid, start_at=_utc(after)):
        task = row.data
        if task["routine_id"] != routine.routine_id or task.get("superseded"):
            continue
        due = datetime.fromisoformat(task["due_at"])
        if due <= after:
            continue
        equivalent = due in wanted and all(task[k] == v for k, v in snapshot.items())
        if editing and task["status"] == "pending" and not equivalent:
            tx.put(row.key, task | {"superseded": True}, expected_token=row.token)
        else:
            wanted.discard(due)
    for due in sorted(wanted):
        tid = str(uuid4())
        tx.put(_key(scope, "task", tid, pid), {
            **snapshot, "task_id": tid, "routine_id": routine.routine_id,
            "family_id": scope.family_id, "profile_id": pid, "due_at": _utc(due),
            "status": "pending", "version": 1, "completed_at": None,
            "completed_by": None, "history": [],
        }, expected_token=None)
    return len(wanted)


def _reschedule(tx, row, routine, cutoff):
    # Rebuild only the existing scheduler horizon. Never generate on a GET.
    data = row.data | routine.model_dump() | {"starts_after": _utc(cutoff)}
    if data.get("through"):
        _reconcile(tx, row.key.scope, routine, cutoff, date.fromisoformat(data["through"]),
                   editing=True)
    tx.put(row.key, data, expected_token=row.token)


def _task_transition(tx, row, action, now, actor=None, note=None):
    task = row.data
    status = {"complete": "completed", "skip": "skipped", "unconfirmed": "unconfirmed"}[action]
    stamp = _utc(now)
    subject = actor.subject if actor else None
    entry = {"action": action, "actor_id": subject, "actor_redacted": False,
             "performed_at": stamp, "resulting_status": status}
    if note is not None:
        entry["note"] = note
    updated = task | {
        "status": status, "history": [*task["history"], entry],
        "version": task["version"] + 1,
    }
    if action == "complete":
        updated.update(completed_at=stamp, completed_by=subject)
    tx.put(row.key, updated, expected_token=row.token)
    event = str(uuid4())
    tx.put(_key(row.key.scope, "timeline", event, row.key.profile_id), {
        "event_id": event, "family_id": task["family_id"], "profile_id": task["profile_id"],
        "actor_id": subject, "event_type": "task_" + status, "reference_type": "task",
        "referenced_id": task["task_id"], "created_at": stamp,
        "summary": f"Task {status}.",
    }, expected_token=None)
    return updated


def _task_view(access, task):
    """Project a stored snapshot without exposing private flags or other actors."""
    access.require_resource(task["family_id"], task["profile_id"])
    if not access.allows("task.read") or task.get("superseded"):
        return None
    if task["status"] == "completed":
        history = task["history"]
        if (
            not history or history[-1]["action"] != "complete"
            or history[-1]["actor_id"] != task["completed_by"]
            or history[-1]["performed_at"] != task["completed_at"]
        ):
            return None
    result = {k: task[k] for k in (
        "family_id", "profile_id", "task_id", "routine_id", "due_at", "status",
        "completed_at", "routine_summary", "version",
    )}
    subject = access.principal.subject
    for name, flag in (("assigned_user_id", "assignee_redacted"),
                       ("completed_by", "completion_actor_redacted")):
        hidden = task[name] is not None and task[name] != subject
        result[name] = None if hidden else task[name]
        result[flag] = hidden
    history = []
    for entry in task["history"]:
        if entry["actor_id"] not in (None, subject):
            if "note" in entry:
                # A required free-text note may identify the hidden actor.
                return None
            entry = entry | {"actor_id": None, "actor_redacted": True}
        history.append(entry)
    result["history"] = history
    actionable = task["status"] in ("pending", "unconfirmed")
    for action in ("complete", "skip"):
        result["can_" + action] = actionable and access.allows(
            "task." + action, assigned_user_id=task["assigned_user_id"]
        )
    return result


def _check_revision(scope, revision):
    if scope.demo:
        if revision is None:
            raise APIError(ErrorCode.DEMO_REVISION_REQUIRED)
        if type(revision) is not int or revision < 1:
            _invalid()
        if revision != scope.demo.revision:
            raise APIError(ErrorCode.STALE_DEMO_REVISION)


def _utc(value: datetime) -> str:
    return value.isoformat().replace("+00:00", "Z")


def _deny() -> Never:
    raise APIError(ErrorCode.PERMISSION_DENIED)


def _missing() -> Never:
    raise APIError(ErrorCode.RESOURCE_NOT_FOUND)


def _invalid() -> Never:
    raise APIError(ErrorCode.VALIDATION_ERROR)


def _fields(body: Document, allowed: set[str], required: tuple[str, ...] = ()) -> None:
    if not isinstance(body, dict) or not body or not set(required) <= body.keys() <= allowed:
        _invalid()


def _key(scope: FamilyScope, kind: str, rid: str, profile_id=None) -> RecordKey:
    return RecordKey(scope=scope, kind=kind, record_id=rid, profile_id=profile_id)


def _get(tx: Transaction, key: RecordKey) -> Record:
    record = tx.get(key)
    if record is None:
        _missing()
    return record


def _rows(fetch, *args, **kwargs) -> Iterator[Record]:
    cursor = None
    while True:
        batch = fetch(*args, page=Query(limit=100, cursor=cursor), **kwargs)
        yield from batch.records
        cursor = batch.next_cursor
        if cursor is None:
            return


def simulated_totals(tx, scope, pid, now):
    """Only the trusted simulator records two-hour totals at interval end."""
    if not scope.demo:
        return []
    totals = []
    for row in _rows(tx.list_records, scope, "observation", profile_id=pid,
                     start_at=_utc(now - timedelta(days=16))):
        data = row.data
        if data["source"] != "simulated" or data["observation_type"] not in (
            "activity_steps", "sleep_minutes",
        ):
            continue
        end = datetime.fromisoformat(data["occurred_at"])
        if end <= now:
            totals.append(WindowTotal(row, Window(start=end - timedelta(hours=2), end=end), True))
    return totals


def _grants(member: Membership) -> dict[str, set[Permission]]:
    return {g.profile_id: set(g.permissions) for g in member.profile_grants}


def _withhold(profile: _Profile, subject: str, rights: set[Permission]) -> None:
    if rights:
        profile.withheld[subject] = sorted(set(profile.withheld.get(subject, [])) | rights)


def _manager(profile: _Profile, actor: str) -> bool:
    return profile.linked_user_id == actor or actor in profile.guardians


def _access(actor: Principal, member: Membership, profile: _Profile) -> ProfileAccess:
    return ProfileAccess(actor, member.family_id, profile.profile_id, member, profile)


def _eligible(actor: Principal, member: Membership, profile: _Profile) -> frozenset[Permission]:
    # Evaluate only the target's eligibility under the current transaction's
    # deadline. This projection has no token scopes and never leaves this check.
    subject = Principal(member.user_id, frozenset(), actor.expires_at)
    return _access(subject, member, profile).effective_permissions()


def _audit(tx: Transaction, scope: FamilyScope, actor: Principal | None, action: str, target: str):
    event = str(uuid4())
    tx.put(_key(scope, "audit", event), {
        "event_id": event, "family_id": scope.family_id,
        "actor_id": actor.subject if actor else None,
        "action": action, "target_id": target, "time": _utc(datetime.now(UTC)),
        "result": "success",
    }, expected_token=None)


_ALERT_STEPS = {
    "new": {"acknowledge": "acknowledged", "dismiss": "dismissed"},
    "acknowledged": {"assign": "assigned", "dismiss": "dismissed"},
    "assigned": {"resolve": "resolved", "dismiss": "dismissed"},
}
_ALERT_TEXT = {
    "created": "Follow-up requested.", "acknowledged": "Follow-up acknowledged.",
    "assigned": "Follow-up assigned.", "resolved": "Follow-up resolved.",
    "dismissed": "Follow-up dismissed.",
}


def _alert_event(tx, scope, alert, actor_id):
    event = str(uuid4())
    state = "created" if alert["status"] == "new" else alert["status"]
    tx.put(_key(scope, "timeline", event, alert["profile_id"]), {
        "family_id": scope.family_id, "profile_id": alert["profile_id"], "event_id": event,
        "actor_id": actor_id, "event_type": "alert_" + state, "reference_type": "alert",
        "referenced_id": alert["alert_id"], "created_at": alert["updated_at"],
        "summary": _ALERT_TEXT[state],
    }, expected_token=None)


def _alert_history(alert: Document, viewer: Subject) -> list[Document] | None:
    """Check original identities and transitions before projecting any part of the alert."""
    state, assigned, stamp = "new", None, alert["created_at"]
    history = []
    for entry in alert["history"]:
        action, actor = entry["action"], entry["actor_id"]
        state = _ALERT_STEPS.get(state, {}).get(action)
        if (not state or state != entry["resulting_status"] or not actor
                or _instant_key(entry["performed_at"]) < _instant_key(stamp)):
            return None
        stamp = entry["performed_at"]
        hidden = actor != viewer
        item = {
            "action": action, "resulting_status": state, "performed_at": stamp,
            "actor_id": None if hidden else actor, "actor_redacted": hidden,
            "assignee_redacted": False,
        }
        if action == "assign":
            assigned = entry.get("assigned_user_id")
            if not assigned:
                return None
            item.update(assigned_user_id=assigned if assigned == viewer else None,
                        assignee_redacted=assigned != viewer)
        elif entry.get("assigned_user_id") is not None:
            return None
        if action == "resolve" and actor != assigned:
            return None
        if action in ("resolve", "dismiss"):
            note = entry.get("note")
            if not isinstance(note, str) or not note.strip():
                return None
            # Never reveal free text written by a hidden actor.
            item["note"] = _ALERT_TEXT[state] if hidden else note
        elif action == "acknowledge" and not hidden and "note" in entry:
            item["note"] = entry["note"]
        history.append(item)
    if (state != alert["status"] or assigned != alert["assigned_user_id"]
            or stamp != alert["updated_at"] or alert["version"] != len(history) + 1):
        return None
    return history


def _alert_action(body: Document) -> str:
    _fields(body, {"action", "expected_version", "assigned_user_id", "note"},
            ("action", "expected_version"))
    action, version = body["action"], body["expected_version"]
    if type(version) is not int or version < 1:
        _invalid()
    if action == "assign":
        if "note" in body:
            _invalid()
        TypeAdapter(Subject).validate_python(body.get("assigned_user_id"))
    elif action in ("acknowledge", "resolve", "dismiss"):
        if "assigned_user_id" in body:
            _invalid()
        if action != "acknowledge" or "note" in body:
            TypeAdapter(NonBlank).validate_python(body.get("note"))
    else:
        _invalid()
    return action


class CareService:
    """Reuse one instance per backend process. Cursors expire on restart."""

    def __init__(
        self,
        repository: Repository,
        account: Callable[[Subject], Account | None],
        *,
        demo_enabled: bool = False,
        demo_pair: tuple[Subject, Subject] | None = None,
        weather: WeatherService | None = None,
        provision_profile: Callable[[Principal, FamilyScope, Document], ProfileAuthority | None] | None = None,
    ):
        self.repository = repository
        self.account = account
        self.demo_enabled = demo_enabled
        self.demo_pair = demo_pair
        self.weather = weather if weather is not None else WeatherService()
        self.provision_profile = provision_profile
        self._cursors = Fernet(Fernet.generate_key())

    def _account(self, subject: Subject) -> Account:
        account = self.account(subject)
        if account is None or account.user.user_id != subject:
            _missing()
        return account

    @contextmanager
    def _transaction(self, actor: Principal) -> Iterator[Transaction]:
        if actor.expires_at <= time():
            raise APIError(ErrorCode.AUTHENTICATION_REQUIRED)
        try:
            with self.repository.transaction() as tx:
                yield tx
                if actor.expires_at <= time():
                    raise APIError(ErrorCode.AUTHENTICATION_REQUIRED)
        except ValidationError:
            raise APIError(ErrorCode.VALIDATION_ERROR) from None
        except WriteConflict:
            raise APIError(ErrorCode.CONFLICT) from None
        except RepositoryError:
            raise APIError(ErrorCode.SERVICE_UNAVAILABLE) from None

    def _memberships(self, tx: Transaction, actor: Principal):
        for row in _rows(tx.memberships, actor.subject):
            scope = row.key.scope
            member = require_membership(actor, scope.family_id, Membership.model_validate(row.data))
            session = None
            if scope.demo:
                if not self.demo_enabled or not self._account(actor.subject).can_simulate:
                    continue
                session = _get(tx, _key(scope, "demo_session", scope.demo.session_id)).data
                if (actor.subject not in session["permitted_participants"] or
                        self.demo_pair and list(self.demo_pair) != session["permitted_participants"]):
                    continue
            yield scope, member, session

    @contextmanager
    def _family(self, actor, family_id, *, write=False, revision=None, admin=False):
        with self._transaction(actor) as tx:
            for scope, member, session in self._memberships(tx, actor):
                if scope.family_id == family_id:
                    break
            else:
                _missing()
            if admin:
                require_admin(actor, family_id, member)
            if write:
                _check_revision(scope, revision)
            family = _get(tx, _key(scope, "family", family_id))
            yield tx, scope, member, family

    def _page(self, actor, scope, kind, query, visible, *, demo_scopes=None, descending=False):
        # Paginate *after* filtering. Bind the opaque continuation to the last
        # visible ID, caller, operation, family, revision and page size.
        binding = [actor.subject, scope.model_dump() if scope else demo_scopes, kind, query.limit]
        after = None
        if query.cursor:
            try:
                previous, after = json.loads(self._cursors.decrypt(query.cursor))
            except (ValueError, InvalidToken):
                raise APIError(ErrorCode.INVALID_CURSOR) from None
            if previous != binding:
                raise APIError(ErrorCode.INVALID_CURSOR)
        items, cursor, last = [], None, None
        for rid, item in visible:
            if after is not None and (rid >= after if descending else rid <= after):
                continue
            if len(items) == query.limit:
                cursor = self._cursors.encrypt(json.dumps([binding, last]).encode()).decode()
                break
            items.append(item)
            last = rid
        return {"items": items, "next_cursor": cursor}

    def get_current_account(self, actor: Principal) -> Me:
        with self._transaction(actor) as tx:
            account = self._account(actor.subject)
            memberships, active = [], None
            for scope, member, session in self._memberships(tx, actor):
                memberships.append(member)
                if session:
                    active = DemoSummary(
                        family_id=scope.family_id, session_id=scope.demo.session_id,
                        revision=scope.demo.revision, expires_at=session["expires_at"],
                        owner_user_id=session["owner_user_id"],
                        can_simulate=account.can_simulate,
                        can_reset=account.can_reset and session["owner_user_id"] == actor.subject,
                    )
            return Me(user=account.user, memberships=memberships, active_demo=active)

    def list_families(self, actor: Principal, page: Query) -> Document:
        with self._transaction(actor) as tx:
            scopes = [scope for scope, _, _ in self._memberships(tx, actor)]
            visible = (
                (scope.family_id, Family.model_validate(
                    _get(tx, _key(scope, "family", scope.family_id)).data
                ).model_dump())
                for scope in scopes
            )
            return self._page(
                actor, None, "families", page, visible,
                demo_scopes=[scope.model_dump() for scope in scopes if scope.demo],
            )

    def get_family(self, actor: Principal, family_id: ResourceId) -> Family:
        with self._family(actor, family_id) as (_, _, _, row):
            return Family.model_validate(row.data)

    def create_family(self, actor: Principal, body: Document) -> Family:
        with self._transaction(actor) as tx:
            if not self._account(actor.subject).can_create_family:
                _deny()
            _fields(body, {"name", "timezone"}, ("name", "timezone"))
            fid = str(uuid4())
            scope = FamilyScope(family_id=fid)
            family = Family(family_id=fid, owner_user_id=actor.subject, **body)
            member = Membership(
                family_id=fid, user_id=actor.subject, role="admin", profile_grants=[],
                active=True, joined_at=_utc(datetime.now(UTC)),
            )
            tx.put(_key(scope, "family", fid), family.model_dump(), expected_token=None)
            tx.put(_key(scope, "membership", actor.subject), member.model_dump(), expected_token=None)
            _audit(tx, scope, actor, "createFamily", fid)
            return family

    def update_family(self, actor, family_id, body, *, revision=None) -> Family:
        with self._family(actor, family_id, write=True, admin=True, revision=revision) as ctx:
            tx, scope, _, row = ctx
            _fields(body, {"name", "timezone"})
            family = Family.model_validate(row.data | body)
            tx.put(row.key, family.model_dump(), expected_token=row.token)
            _audit(tx, scope, actor, "updateFamily", family_id)
            return family

    def list_memberships(self, actor, family_id, page: Query) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            if member.role != "admin":
                return self._page(actor, scope, "members", page, [(actor.subject, member.model_dump())])
            visible = (
                (row.key.record_id, Membership.model_validate(row.data).model_dump())
                for row in _rows(tx.list_records, scope, "membership")
            )
            result = self._page(actor, scope, "members", page, visible)
            authority = self._account(actor.subject).grant_authority
            if any(fid == family_id and rights for (fid, _), rights in authority.items()):
                targets = {m["user_id"] for m in result["items"]}
                result["pending_restorations"] = [
                    item for item in self._pending(tx, scope)
                    if item["user_id"] in targets and set(item["permissions"]) <=
                    authority.get((family_id, item["profile_id"]), frozenset())
                ]
            return result

    def create_membership(self, actor, family_id, body, *, revision=None) -> Membership:
        _fields(body, {"user_id", "role", "profile_grants"}, ("user_id", "role", "profile_grants"))
        if not isinstance(body["user_id"], str) or not body["user_id"].strip():
            _invalid()
        return self._change_member(actor, family_id, body["user_id"], body, revision, "createMembership")

    def update_membership(self, actor, family_id, user_id, body, *, revision=None) -> Membership:
        audit = _restoration_attempt("apply") if "apply_restoration" in body else nullcontext()
        with audit:
            return self._change_member(actor, family_id, user_id, body, revision, "updateMembership")

    def revoke_membership(self, actor, family_id, user_id, *, revision=None) -> None:
        self._change_member(actor, family_id, user_id, {}, revision, "revokeMembership")

    def _change_member(self, actor, fid, uid, body, revision, action):
        with self._family(actor, fid, write=True, admin=True, revision=revision) as ctx:
            tx, scope, _, family = ctx
            key = _key(scope, "membership", uid)
            row = tx.get(key)
            old = Membership.model_validate(row.data) if row else None
            if action == "createMembership":
                if scope.demo:
                    # The server provisions exactly two participants at creation.
                    _deny()
                if fid not in self._account(uid).eligible_families:
                    _missing()
                if old and old.active:
                    raise APIError(ErrorCode.CONFLICT)
                new = Membership(family_id=fid, active=True, joined_at=_utc(datetime.now(UTC)), **body)
            elif not old or not old.active:
                _missing()
            elif action == "revokeMembership":
                new = old.model_copy(update={"active": False, "profile_grants": []})
            elif "apply_restoration" in body:
                _fields(body, {"apply_restoration"})
                return self._apply(tx, scope, actor, row, old, body["apply_restoration"])
            else:
                _fields(body, {"role", "profile_grants"})
                new = Membership.model_validate(old.model_dump() | body)

            if uid == actor.subject and new != old:
                _deny()
            if uid == family.data["owner_user_id"] and (
                not old or not new.active or new.role != old.role
            ):
                _deny()
            # Changing this member cannot remove the last admin: a distinct
            # active administrator is required for every role change/revocation.
            before, after = _grants(old) if old else {}, _grants(new)
            rights = self._account(actor.subject).grant_authority
            for pid in before.keys() | after.keys():
                previous, requested = before.get(pid, set()), after.get(pid, set())
                if previous == requested and old and old.role == new.role:
                    continue
                record = _get(tx, _key(scope, "profile", pid, pid))
                profile = _Profile.model_validate(record.data)
                added = requested - previous
                if added or (old and old.role != new.role and requested):
                    if not requested <= rights.get((fid, pid), frozenset()):
                        _deny()
                    if not requested <= _eligible(actor, new, profile):
                        _deny()
                _withhold(profile, uid, previous - requested)
                tx.put(record.key, profile.model_dump(), expected_token=record.token)
            tx.put(key, new.model_dump(), expected_token=row.token if row else None)
            self._invalidate(tx, scope)
            _audit(tx, scope, actor, action, uid)
            return new

    def _view(self, tx, scope, actor, member, profile, *, detail=False):
        access = _access(actor, member, profile)
        permissions = access.effective_permissions()
        manager = detail and _manager(profile, actor.subject)
        result = {"profile_id": profile.profile_id, "consent_status": profile.consent_status}
        if manager:
            access.require_consent_manager()
            result["sharing_limits"] = [limit.model_dump() for limit in profile.sharing_limits]
            result["pending_restorations"] = list(self._pending(tx, scope, profile.profile_id))
        if "profile.read" not in permissions:
            return result if manager else None
        result.update(
            family_id=scope.family_id, display_name=profile.display_name,
            profile_type=profile.profile_type, timezone=profile.timezone,
            permitted_context=sorted(permissions),
            linked_user_id=profile.linked_user_id if manager else None,
        )
        if manager and profile.contact is not None:
            result["contact"] = profile.contact
        return result

    def list_profiles(self, actor, family_id, page: Query) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            def visible():
                for row in _rows(tx.list_records, scope, "profile"):
                    profile = _Profile.model_validate(row.data)
                    view = self._view(tx, scope, actor, member, profile)
                    if view is not None:
                        yield profile.profile_id, view

            return self._page(actor, scope, "profiles", page, visible())

    def get_profile(self, actor, family_id, profile_id) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            row = _get(tx, _key(scope, "profile", profile_id, profile_id))
            profile = _Profile.model_validate(row.data)
            result = self._view(tx, scope, actor, member, profile, detail=True)
            if result is None:
                _missing()
            return result

    def create_profile(self, actor, family_id, body, *, revision=None) -> Document:
        with self._family(actor, family_id, write=True, revision=revision) as ctx:
            tx, scope, member, _ = ctx
            required = ("display_name", "profile_type", "timezone")
            _fields(body, {*required, "contact"}, required)
            if "contact" in body and body["contact"] is None:
                _invalid()
            if member.role not in ("parent", "self", "admin") or not self.provision_profile:
                _deny()
            authority = self.provision_profile(actor, scope, body.copy())
            if authority is None:
                _deny()
            pid = str(uuid4())
            profile = _Profile(
                family_id=family_id, profile_id=pid, **body,
                consent_status=authority.consent, linked_user_id=authority.linked_user_id,
                guardians=list(authority.guardians), sharing_limits=[], withheld={}, delegations={},
            )
            grant = ProfileGrant(profile_id=pid, permissions=list(authority.initial_grants))
            member.profile_grants.append(grant)
            result = self._view(tx, scope, actor, member, profile)
            if result is None or set(grant.permissions) != set(result["permitted_context"]):
                _deny()
            own = _get(tx, _key(scope, "membership", actor.subject))
            tx.put(own.key, member.model_dump(), expected_token=own.token)
            tx.put(_key(scope, "profile", pid, pid), profile.model_dump(), expected_token=None)
            _audit(tx, scope, actor, "createProfile", pid)
            return result

    def update_profile(self, actor, family_id, profile_id, body, *, revision=None) -> None:
        audit = (
            _restoration_attempt("authorize_or_withdraw")
            if "restoration_authorization" in body else nullcontext()
        )
        with audit, self._family(actor, family_id, write=True, revision=revision) as ctx:
            tx, scope, member, _ = ctx
            row = _get(tx, _key(scope, "profile", profile_id, profile_id))
            profile = _Profile.model_validate(row.data)
            access = _access(actor, member, profile)
            if "restoration_authorization" in body:
                _fields(body, {"restoration_authorization"})
                access.require_consent_manager()
                self._authorize(tx, scope, actor, profile, body["restoration_authorization"])
                return
            if "consent_status" in body or "sharing_limits" in body:
                _fields(body, {"consent_status", "sharing_limits"})
                access.require_consent_manager()
                updated = _Profile.model_validate(row.data | body)
                self._restrict(tx, scope, access, updated)
            else:
                _fields(body, {"display_name", "timezone", "contact"})
                access.require("profile.update")
                updated = _Profile.model_validate(row.data | body)
            tx.put(row.key, updated.model_dump(), expected_token=row.token)
            if updated.timezone != profile.timezone:
                cutoff = _now()
                for stored in _rows(tx.list_records, scope, "routine", profile_id=profile_id):
                    routine = _routine(stored.data)
                    if routine.active:
                        routine.timezone = updated.timezone
                        _reschedule(tx, stored, routine, cutoff)
            self._invalidate(tx, scope, profile_id)
            _audit(tx, scope, actor, "updateProfile", profile_id)

    def remove_profile(self, actor, family_id, profile_id, *, revision=None) -> None:
        with self._family(actor, family_id, write=True, revision=revision) as ctx:
            tx, scope, member, _ = ctx
            row = _get(tx, _key(scope, "profile", profile_id, profile_id))
            _access(actor, member, _Profile.model_validate(row.data)).require_consent_manager()
            # No verified safe-removal workflow yet. Never orphan care records.
            _deny()

    def _restrict(self, tx, scope, access, updated):
        old = access.profile
        allowed = {"pending": {"granted", "revoked"}, "granted": {"revoked"}, "revoked": {"pending"}}
        if updated.consent_status != old.consent_status:
            if updated.consent_status not in allowed[old.consent_status]:
                _deny()
        members = [
            Membership.model_validate(row.data)
            for row in _rows(tx.list_records, scope, "membership")
        ]
        access.require_sharing_replacement(updated.sharing_limits, targets=members)
        limits = {limit.user_id: set(limit.permissions) for limit in updated.sharing_limits}
        for member in members:
            uid = member.user_id
            granted = _grants(member).get(updated.profile_id, set())
            if updated.consent_status != "granted":
                _withhold(updated, uid, granted)
            if uid in limits:
                _withhold(updated, uid, granted - limits[uid])

    # R02 approvals are separate private records. A state change invalidates
    # only affected approvals, including changes later reversed by another edit.
    def _binding(self, tx, scope, profile, target, approver):
        manager = _get(tx, _key(scope, "membership", approver))
        if (
            not target.active or not manager.data["active"]
            or not _manager(profile, approver) or profile.consent_status != "granted"
        ):
            _deny()
        uid = target.user_id
        return {
            "generation": target.joined_at, "role": target.role,
            "approver_generation": manager.data["joined_at"],
            "approver_role": manager.data["role"],
            "grants": sorted(_grants(target).get(profile.profile_id, set())),
            "withheld": sorted(profile.withheld.get(uid, [])),
            "delegated": sorted(profile.delegations.get(uid, [])),
            "limit": next((sorted(l.permissions) for l in profile.sharing_limits if l.user_id == uid), None),
            "linked": profile.linked_user_id == approver,
            "guardian": approver in profile.guardians,
        }

    def _valid(self, tx, row):
        data, scope = row.data, row.key.scope
        if data["state"] != "pending" or datetime.fromisoformat(data["expires_at"]) <= datetime.now(UTC):
            return False
        pid = row.key.profile_id
        try:
            profile = _Profile.model_validate(_get(tx, _key(scope, "profile", pid, pid)).data)
            target = Membership.model_validate(_get(tx, _key(scope, "membership", data["user_id"])).data)
            return data["binding"] == self._binding(tx, scope, profile, target, data["approver"])
        except APIError:
            return False

    def _approvals(self, tx, scope, pid=None):
        return _rows(tx.list_records, scope, "restoration", profile_id=pid)

    def _pending(self, tx, scope, pid=None):
        fields = ("authorization_id", "family_id", "profile_id", "user_id",
                  "permissions", "issued_at", "expires_at")
        for row in self._approvals(tx, scope, pid):
            if self._valid(tx, row):
                yield {name: row.data[name] for name in fields}

    def _invalidate(self, tx, scope, pid=None):
        for row in self._approvals(tx, scope, pid):
            if row.data["state"] == "pending" and not self._valid(tx, row):
                tx.put(row.key, row.data | {"state": "invalid"}, expected_token=row.token)

    def _authorize(self, tx, scope, actor, profile, request):
        if not isinstance(request, dict):
            _invalid()
        pid = profile.profile_id
        if "withdraw" in request:
            if request.keys() != {"withdraw", "authorization_id"} or request["withdraw"] is not True:
                _invalid()
            aid = TypeAdapter(ResourceId).validate_python(request["authorization_id"])
            row = _get(tx, _key(scope, "restoration", aid, pid))
            if not self._valid(tx, row):
                raise APIError(ErrorCode.CONFLICT)
            tx.put(row.key, row.data | {"state": "withdrawn"}, expected_token=row.token)
            _audit(tx, scope, actor, "withdrawRestoration", aid)
            return
        if request.keys() != {"user_id", "permissions"}:
            _invalid()
        uid = TypeAdapter(Subject).validate_python(request["user_id"])
        permissions = TypeAdapter(Permissions).validate_python(request["permissions"], strict=True)
        if not permissions:
            _invalid()
        target = Membership.model_validate(_get(tx, _key(scope, "membership", uid)).data)
        binding = self._binding(tx, scope, profile, target, actor.subject)
        if not set(permissions) <= set(binding["withheld"]):
            _deny()
        for row in self._approvals(tx, scope, pid):
            if row.data["user_id"] == uid and row.data["state"] == "pending":
                tx.put(row.key, row.data | {"state": "replaced"}, expected_token=row.token)
        now = datetime.now(UTC)
        expires = now + timedelta(days=1)
        if scope.demo:
            session = _get(tx, _key(scope, "demo_session", scope.demo.session_id))
            expires = min(expires, datetime.fromisoformat(session.data["expires_at"]))
        aid = str(uuid4())
        tx.put(_key(scope, "restoration", aid, pid), {
            "authorization_id": aid, "family_id": scope.family_id, "profile_id": pid,
            "user_id": uid, "permissions": permissions, "issued_at": _utc(now),
            "expires_at": _utc(expires), "binding": binding, "approver": actor.subject,
            "state": "pending",
        }, expected_token=None)
        _audit(tx, scope, actor, "authorizeRestoration", aid)

    def _apply(self, tx, scope, actor, membership_row, target, request):
        if not isinstance(request, dict) or request.keys() != {"authorization_id"}:
            _invalid()
        aid = TypeAdapter(ResourceId).validate_python(request["authorization_id"])
        row = next((r for r in self._approvals(tx, scope) if r.key.record_id == aid), None)
        if not row or row.data["user_id"] != target.user_id:
            _missing()
        pid = row.key.profile_id
        permissions = set(row.data["permissions"])
        rights = self._account(actor.subject).grant_authority.get((scope.family_id, pid), frozenset())
        if not permissions <= rights:
            _missing()
        if actor.subject in (target.user_id, row.data["approver"]):
            _deny()
        if not self._valid(tx, row):
            raise APIError(ErrorCode.CONFLICT)
        record = _get(tx, _key(scope, "profile", pid, pid))
        profile = _Profile.model_validate(record.data)
        uid = target.user_id
        profile.withheld[uid] = sorted(set(profile.withheld[uid]) - permissions)
        for limit in profile.sharing_limits:
            if limit.user_id == uid:
                limit.permissions = sorted(set(limit.permissions) | permissions)
        grants = _grants(target)
        grants.setdefault(pid, set()).update(permissions)
        target.profile_grants = [
            ProfileGrant(profile_id=key, permissions=sorted(values)) for key, values in grants.items()
        ]
        if not permissions <= _eligible(actor, target, profile):
            raise APIError(ErrorCode.CONFLICT)
        tx.put(record.key, profile.model_dump(), expected_token=record.token)
        tx.put(membership_row.key, target.model_dump(), expected_token=membership_row.token)
        tx.put(row.key, row.data | {"state": "consumed"}, expected_token=row.token)
        _audit(tx, scope, actor, "applyRestoration", aid)
        return target

    def _profile_access(self, tx, scope, member, actor, pid):
        row = _get(tx, _key(scope, "profile", pid, pid))
        profile = _Profile.model_validate(row.data)
        access = _access(actor, member, profile)
        access.require_resource(scope.family_id, pid)
        return access

    def create_observation(
        self, actor, family_id, profile_id, body: Document, *, idempotency_key, revision=None,
    ) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            access = self._profile_access(tx, scope, member, actor, profile_id)
            access.require("observation.create")
            access.require("observation.read")
            _check_revision(scope, revision)
            if idempotency_key is None:
                raise APIError(ErrorCode.IDEMPOTENCY_KEY_REQUIRED)
            key = ReplayKey(actor=actor.subject, operation="createObservation",
                            key=idempotency_key, scope=scope, target_id=profile_id)
            fields = _OBSERVATION.validate_python(body).model_dump()
            payload = json.dumps(body, sort_keys=True, separators=(",", ":"))
            fingerprint = hashlib.sha256(payload.encode()).hexdigest()
            previous = tx.get_replay(key)
            if previous:
                if previous.fingerprint != fingerprint:
                    raise APIError(ErrorCode.IDEMPOTENCY_CONFLICT)
                if previous.status is None:
                    raise APIError(ErrorCode.IDEMPOTENCY_IN_PROGRESS)
                saved = _get(tx, _key(scope, "observation", previous.body["observation_id"],
                                      profile_id))
                if saved.data != previous.body:
                    _missing()
                return previous.body

            now = _now()
            stamp = _utc(now)
            required = _PROFILE_TYPES.get(fields["observation_type"])
            if required and required != access.profile.profile_type:
                _invalid()
            if _instant_key(fields["occurred_at"]) > _instant_key(stamp):
                _invalid()
            oid, event = str(uuid4()), str(uuid4())
            result = fields | {
                "family_id": family_id, "profile_id": profile_id, "observation_id": oid,
                "recorded_by": actor.subject, "created_at": stamp,
            }
            tx.put(_key(scope, "observation", oid, profile_id), result, expected_token=None)
            tx.put(_key(scope, "timeline", event, profile_id), {
                "event_id": event, "family_id": family_id, "profile_id": profile_id,
                "actor_id": actor.subject, "event_type": "observation_recorded",
                "reference_type": "observation", "referenced_id": oid,
                "created_at": stamp, "summary": "Observation recorded.",
            }, expected_token=None)
            _audit(tx, scope, actor, "createObservation", oid)
            tx.put_replay(key, Replay(fingerprint=fingerprint, status=201, body=result,
                                      expires_at=_utc(now + timedelta(days=1))))
            return result

    def list_observations(
        self, actor, family_id, profile_id, page: Query, *, observation_type=None,
        start_at=None, end_at=None,
    ) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            access = self._profile_access(tx, scope, member, actor, profile_id)
            access.require("observation.read")
            _check_window(start_at, end_at)
            if observation_type is not None:
                TypeAdapter(ObservationType).validate_python(observation_type)

            def visible():
                for row in _rows(tx.list_records, scope, "observation", profile_id=profile_id,
                                 start_at=start_at, end_at=end_at):
                    data = row.data
                    access.require_resource(data["family_id"], data["profile_id"])
                    if observation_type is None or data["observation_type"] == observation_type:
                        yield _history_key(data["occurred_at"], row.key.record_id), data

            filters = ["observations", profile_id, observation_type, start_at, end_at]
            return self._page(actor, scope, filters, page, visible(), descending=True)

    def create_reading(
        self, actor, family_id, profile_id, body: Document, *, revision=None,
    ) -> EnvironmentReading:
        with self._family(actor, family_id) as (tx, scope, member, _):
            access = self._profile_access(tx, scope, member, actor, profile_id)
            access.require("environment.create")
            _check_revision(scope, revision)
            now = _now()
            reading = self.weather.manual_reading(scope, access, body, now=now)
            rid, event = reading["reading_id"], str(uuid4())
            # Freshness changes over time. Persist the measurement and private provenance.
            stored = {k: v for k, v in reading.items() if k != "freshness"}
            stored.update(recorded_by=actor.subject, created_at=_utc(now))
            tx.put(_key(scope, "environment", rid, profile_id), stored, expected_token=None)
            tx.put(_key(scope, "timeline", event, profile_id), {
                "event_id": event, "family_id": family_id, "profile_id": profile_id,
                "actor_id": actor.subject, "event_type": "environment_recorded",
                "reference_type": "environment", "referenced_id": rid,
                "created_at": stored["created_at"], "summary": "Indoor reading recorded.",
            }, expected_token=None)
            _audit(tx, scope, actor, "createReading", rid)
            return reading

    def list_readings(
        self, actor, family_id, profile_id, page: Query, *, location_scope: LocationScope | None = None,
        start_at=None, end_at=None,
    ) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            access = self._profile_access(tx, scope, member, actor, profile_id)
            access.require("environment.read")
            _check_window(start_at, end_at)
            if location_scope is not None:
                TypeAdapter(LocationScope).validate_python(location_scope)
            now = _now()

            def visible():
                for row in _rows(tx.list_records, scope, "environment", profile_id=profile_id,
                                 start_at=start_at, end_at=end_at):
                    reading = self.weather.reading_view(scope, access, row, now=now)
                    if reading is None:
                        continue
                    if location_scope is None or reading["location_scope"] == location_scope:
                        yield _history_key(reading["observed_at"], row.key.record_id), reading

            filters = ["environment", profile_id, location_scope, start_at, end_at]
            return self._page(actor, scope, filters, page, visible(), descending=True)

    def get_weather(self, actor, family_id, profile_id) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            access = self._profile_access(tx, scope, member, actor, profile_id)
            rows = _rows(tx.list_records, scope, "environment", profile_id=profile_id)
            return self.weather.get_weather(scope, access, rows, now=_now())

    def _alert_members(self, tx, scope, profile, deadline):
        """Project stored eligibility only. These subjects cannot authorize a request."""
        participants = None
        if scope.demo:
            session = _get(tx, _key(scope, "demo_session", scope.demo.session_id))
            participants = session.data["permitted_participants"]
        for row in _rows(tx.list_records, scope, "membership"):
            member = Membership.model_validate(row.data)
            if (not member.active or member.user_id != row.key.record_id
                    or member.family_id != scope.family_id
                    or participants is not None and member.user_id not in participants):
                continue
            subject = Principal(member.user_id, frozenset(), deadline)
            access = _access(subject, member, profile)
            if access.allows("alert.read"):
                yield access

    def persist_context_alert(
        self, scope: FamilyScope, profile_id: ResourceId, window: Window, *,
        totals: Iterable[WindowTotal] = (), rules: ContextRules | None = None,
        transaction: Transaction | None = None,
    ) -> ResourceId | None:
        """Trusted job only. Coverage is supplied by the job, never by a client."""
        if scope.demo and not self.demo_enabled:
            return None
        with nullcontext(transaction) if transaction is not None else self.repository.transaction() as tx:
            profile = _get(tx, _key(scope, "profile", profile_id, profile_id))
            policy = _Profile.model_validate(profile.data)
            if policy.consent_status != "granted":
                return None
            now = _now()
            rules = rules or ContextRules()
            # Re-read each supplied total under the transaction's scope and token.
            verified = []
            for total in totals:
                key = total.record.key
                if key.scope != scope or key.kind != "observation" or key.profile_id != profile_id:
                    continue
                record = tx.get(key)
                if record is None or record.token != total.record.token:
                    raise WriteConflict("Observation coverage changed")
                verified.append(replace(total, record=record))
            tasks = list(_rows(tx.list_records, scope, "task", profile_id=profile_id,
                               start_at=_utc(window.start.astimezone(UTC)),
                               end_at=_utc(window.end.astimezone(UTC))))
            readings = list(_rows(tx.list_records, scope, "environment", profile_id=profile_id,
                                  start_at=_utc(window.start.astimezone(UTC))))
            # Collect only signals supported for at least one eligible member.
            # Keep evidence references private and recompute each reader's view below.
            reasons = {}
            candidate = None
            for access in self._alert_members(tx, scope, policy, int(time()) + 60):
                group = evaluate_context(
                    profile, access, window, as_of=now, totals=verified, tasks=tasks,
                    readings=readings, rules=rules, weather=self.weather,
                )
                if group is not None:
                    if candidate is None or group.priority == "follow_up":
                        candidate = group
                    for signal in group.signals:
                        reasons[signal.code] = [ref.model_dump() for ref in signal.evidence]
            if candidate is None:
                return None
            dedupe = _key(scope, "alert_dedupe", candidate.dedupe_key, profile_id)
            existing = tx.get(dedupe)
            if existing is not None:
                return existing.data["alert_id"]

            aid, stamp = str(uuid4()), _utc(now)
            refs = {(ref["type"], ref["id"]) for evidence in reasons.values() for ref in evidence}
            alert = {
                "family_id": scope.family_id, "profile_id": profile_id, "alert_id": aid,
                "type": "context_follow_up", "priority": candidate.priority, "reasons": reasons,
                "created_at": stamp, "updated_at": stamp, "status": "new", "version": 1,
                "assigned_user_id": None, "history": [], "rule_version": candidate.rule_version,
                "dedupe_key": candidate.dedupe_key, "window": window.model_dump(mode="json"),
                "timezone": policy.timezone, "rules": rules.model_dump(),
                "observations": {
                    t.record.key.record_id: {
                        "token": t.record.token, "window": t.window.model_dump(mode="json"),
                    }
                    for t in verified if ("observation", t.record.key.record_id) in refs
                },
                "tasks": sorted(rid for kind, rid in refs if kind == "task"),
                "readings": {
                    r.key.record_id: r.token for r in readings
                    if ("environment", r.key.record_id) in refs
                },
            }
            tx.put(dedupe, {"dedupe_key": dedupe.record_id, "alert_id": aid}, expected_token=None)
            tx.put(_key(scope, "alert", aid, profile_id), alert, expected_token=None)
            _alert_event(tx, scope, alert, None)
            _audit(tx, scope, None, "createAlert", aid)
            return aid

    def _alert_view(self, tx, scope, access, row):
        data, pid = row.data, access.profile_id
        if (not access.allows("alert.read") or row.key.scope != scope
                or row.key.profile_id != pid or data["profile_id"] != pid
                or data["family_id"] != scope.family_id or data["alert_id"] != row.key.record_id):
            return None
        viewer = access.principal.subject
        history = _alert_history(data, viewer)
        if history is None:
            return None
        profile = _get(tx, _key(scope, "profile", pid, pid))
        profile = replace(profile, data=profile.data | {"timezone": data["timezone"]})
        totals, tasks, readings = [], [], []
        if access.allows("observation.read") and access.allows("insight.read"):
            for oid, coverage in data["observations"].items():
                ref = tx.get(_key(scope, "observation", oid, pid))
                if ref and ref.token == coverage["token"]:
                    period = Window.model_validate_json(json.dumps(coverage["window"]))
                    totals.append(WindowTotal(ref, period, True))
        if access.allows("task.read"):
            for tid in data["tasks"]:
                ref = tx.get(_key(scope, "task", tid, pid))
                if ref is None or _task_view(access, ref.data) is None:
                    continue
                # Late confirmation does not erase the original grace-period event.
                first = ref.data["history"][:1]
                if first and first[0]["action"] == "unconfirmed":
                    tasks.append(replace(ref, data=ref.data | {
                        "status": "unconfirmed", "history": first,
                        "completed_by": None, "completed_at": None,
                    }))
        if access.allows("environment.read"):
            for rid, token in data["readings"].items():
                ref = tx.get(_key(scope, "environment", rid, pid))
                if ref and ref.token == token:
                    readings.append(ref)
        explanation = explain_context(
            profile, access, Window.model_validate_json(json.dumps(data["window"])),
            as_of=datetime.fromisoformat(data["created_at"]), totals=totals, tasks=tasks,
            readings=readings, rules=ContextRules.model_validate(data["rules"]),
            weather=self.weather,
        )
        if explanation is None:
            return None
        assigned = data["assigned_user_id"]
        result = {k: data[k] for k in (
            "family_id", "profile_id", "alert_id", "status", "created_at", "updated_at", "version",
        )}
        return result | explanation.model_dump() | {
            "assigned_user_id": assigned if assigned == viewer else None,
            "assignee_redacted": assigned is not None and assigned != viewer, "history": history,
        }

    def _alert_assignees(self, tx, scope, access, row):
        for target in self._alert_members(tx, scope, access.profile, access.principal.expires_at):
            uid = target.principal.subject
            if (target.allows("alert.resolve", assigned_user_id=uid)
                    and self._alert_view(tx, scope, target, row) is not None):
                yield uid

    def _actionable(self, tx, scope, access, row):
        for action in _ALERT_STEPS.get(row.data["status"], {}):
            if not access.allows("alert." + action, assigned_user_id=row.data["assigned_user_id"]):
                continue
            if action != "assign" or any(self._alert_assignees(tx, scope, access, row)):
                return True
        return False

    def list_alerts(
        self, actor, family_id, page: Query, *, profile_id=None, status=None,
        start_at=None, end_at=None,
    ) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            _check_window(start_at, end_at)
            if status is not None:
                TypeAdapter(AlertStatus).validate_python(status)
            profiles, visible, count = {}, [], 0
            # The badge spans all authorized open records, even outside this page/filter.
            for row in _rows(tx.list_records, scope, "alert", profile_id=profile_id):
                pid = row.key.profile_id
                if pid not in profiles:
                    profiles[pid] = self._profile_access(tx, scope, member, actor, pid)
                access = profiles[pid]
                view = self._alert_view(tx, scope, access, row)
                if view is None:
                    continue
                if self._actionable(tx, scope, access, row):
                    count += 1
                stamp = _instant_key(view["created_at"])
                if (status is not None and status != view["status"]
                        or start_at is not None and stamp < _instant_key(start_at)
                        or end_at is not None and stamp >= _instant_key(end_at)):
                    continue
                del view["history"]
                visible.append((_history_key(view["created_at"], view["alert_id"]), view))
            filters = ["alerts", profile_id, status, start_at, end_at]
            result = self._page(actor, scope, filters, page, visible, descending=True)
            return result | {"actionable_count": count}

    def _find_alert(self, tx, scope, member, actor, alert_id):
        for row in _rows(tx.list_records, scope, "alert"):
            if row.key.record_id == alert_id:
                access = self._profile_access(tx, scope, member, actor, row.key.profile_id)
                view = self._alert_view(tx, scope, access, row)
                if view is not None:
                    return row, access, view
                break
        _missing()

    def get_alert(self, actor, family_id, alert_id) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            _, _, view = self._find_alert(tx, scope, member, actor, alert_id)
            return view

    def apply_alert_action(self, actor, family_id, alert_id, body, *, revision=None) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            row, access, _ = self._find_alert(tx, scope, member, actor, alert_id)
            alert = row.data
            action = _alert_action(body)
            assigned = alert["assigned_user_id"]
            access.require("alert." + action, assigned_user_id=assigned)
            _check_revision(scope, revision)
            if body["expected_version"] != alert["version"]:
                raise APIError(ErrorCode.STALE_VERSION)
            status = _ALERT_STEPS.get(alert["status"], {}).get(action)
            if status is None:
                raise APIError(ErrorCode.INVALID_TRANSITION)
            stamp = _utc(_now())
            entry = {"action": action, "actor_id": actor.subject, "performed_at": stamp,
                     "resulting_status": status}
            if action == "assign":
                assigned = body["assigned_user_id"]
                if assigned not in self._alert_assignees(tx, scope, access, row):
                    _missing()
                entry["assigned_user_id"] = assigned
            if "note" in body:
                entry["note"] = body["note"]
            updated = alert | {
                "status": status, "version": alert["version"] + 1, "updated_at": stamp,
                "assigned_user_id": assigned, "history": [*alert["history"], entry],
            }
            result = self._alert_view(tx, scope, access, replace(row, data=updated))
            if result is None:
                _missing()
            tx.put(row.key, updated, expected_token=row.token)
            _alert_event(tx, scope, updated, actor.subject)
            _audit(tx, scope, actor, "applyAlertAction", alert_id)
            return result

    def _timeline_view(self, tx, scope, access, row, now):
        # Reconstruct summaries from authorized references, never stored free text.
        event = row.data
        pid = row.key.profile_id
        kind, rid = event["reference_type"], event["referenced_id"]
        if (event["family_id"] != scope.family_id or event["profile_id"] != pid
                or event["event_id"] != row.key.record_id):
            return None
        if (kind not in ("observation", "environment", "task", "alert")
                or not access.allows(kind + ".read")):
            return None
        ref = tx.get(_key(scope, kind, rid, pid))
        if ref is None:
            return None
        data = ref.data
        id_field = "reading_id" if kind == "environment" else kind + "_id"
        if (data.get("family_id") != scope.family_id or data.get("profile_id") != pid
                or data.get(id_field) != rid):
            return None
        if kind == "alert":
            view = self._alert_view(tx, scope, access, ref)
            if view is None:
                return None
            if event["event_type"] == "alert_created":
                if event["actor_id"] is not None or event["created_at"] != view["created_at"]:
                    return None
                summary = _ALERT_TEXT["created"]
            else:
                for entry in view["history"]:
                    state = entry["resulting_status"]
                    if (not entry["actor_redacted"] and entry["actor_id"] == event["actor_id"]
                            and entry["performed_at"] == event["created_at"]
                            and event["event_type"] == "alert_" + state):
                        summary = _ALERT_TEXT[state]
                        break
                else:
                    return None
        elif kind == "environment":
            reading = self.weather.reading_view(scope, access, ref, now=now)
            if (reading is None or event["event_type"] != "environment_recorded"
                    or event["created_at"] != data.get("created_at")
                    or event["actor_id"] != data.get("recorded_by")):
                return None
            # Timeline has no redaction field and a null actor denotes a system event.
            if event["actor_id"] not in (None, access.principal.subject):
                return None
            if reading["source"] == "manual" and event["actor_id"] is None:
                return None
            label = {"manual": "Indoor", "provider": "Outdoor", "simulated": "Simulated"}
            summary = f"{label[reading['source']]} reading recorded."
        elif kind == "observation":
            if (event["event_type"] != "observation_recorded"
                    or event["actor_id"] != data["recorded_by"]
                    or event["created_at"] != data["created_at"]):
                return None
            summary = "Observation recorded."
        else:
            task = _task_view(access, data)
            if task is None:
                return None
            # No actor-redaction field exists on timeline events. Omit hidden actors.
            for entry in task["history"]:
                status = entry["resulting_status"]
                if (not entry["actor_redacted"] and entry["actor_id"] == event["actor_id"]
                        and entry["performed_at"] == event["created_at"]
                        and event["event_type"] == "task_" + status):
                    summary = f"Task {status}."
                    break
            else:
                return None
        return {name: event[name] for name in (
            "family_id", "profile_id", "event_id", "actor_id", "event_type",
            "referenced_id", "created_at", "reference_type",
        )} | {"summary": summary}

    def list_timeline(
        self, actor, family_id, page: Query, *, profile_id=None, start_at=None, end_at=None,
    ) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            _check_window(start_at, end_at)
            now = _now()
            profiles = {}

            def visible():
                for row in _rows(tx.list_records, scope, "timeline", profile_id=profile_id,
                                 start_at=start_at, end_at=end_at):
                    pid = row.key.profile_id
                    if pid not in profiles:
                        profiles[pid] = self._profile_access(tx, scope, member, actor, pid)
                    access = profiles[pid]
                    if access.allows("timeline.read"):
                        event = self._timeline_view(tx, scope, access, row, now)
                        if event is not None:
                            yield _history_key(event["created_at"], row.key.record_id), event

            filters = ["timeline", profile_id, start_at, end_at]
            return self._page(actor, scope, filters, page, visible(), descending=True)

    def list_routines(self, actor, family_id, profile_id, page: Query) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            access = self._profile_access(tx, scope, member, actor, profile_id)
            access.require("routine.read")
            visible = (
                (row.key.record_id, _routine(row.data).model_dump())
                for row in _rows(tx.list_records, scope, "routine", profile_id=profile_id)
            )
            return self._page(actor, scope, ["routines", profile_id], page, visible)

    def _validate_schedule(self, tx, scope, access, routine):
        if routine.timezone != access.profile.timezone:
            _invalid()
        if routine.assigned_user_id is not None:
            row = _get(tx, _key(scope, "membership", routine.assigned_user_id))
            target = Membership.model_validate(row.data)
            if not target.active or "task.complete" not in _eligible(access.principal, target, access.profile):
                _deny()

    def create_routine(self, actor, family_id, profile_id, body, *, revision=None) -> Routine:
        with self._family(actor, family_id, write=True, revision=revision) as ctx:
            tx, scope, member, _ = ctx
            access = self._profile_access(tx, scope, member, actor, profile_id)
            access.require("routine.manage")
            rid = str(uuid4())
            fields = RoutineCreate.model_validate(body)
            routine = Routine(family_id=family_id, profile_id=profile_id, routine_id=rid,
                              active=True, **fields.model_dump())
            self._validate_schedule(tx, scope, access, routine)
            tx.put(_key(scope, "routine", rid, profile_id),
                   routine.model_dump() | {"starts_after": _utc(_now()), "through": None},
                   expected_token=None)
            _audit(tx, scope, actor, "createRoutine", rid)
            return routine

    def update_routine(self, actor, family_id, profile_id, routine_id, body, *, revision=None) -> Routine:
        with self._family(actor, family_id, write=True, revision=revision) as ctx:
            tx, scope, member, _ = ctx
            access = self._profile_access(tx, scope, member, actor, profile_id)
            access.require("routine.manage")
            row = _get(tx, _key(scope, "routine", routine_id, profile_id))
            _fields(body, set(RoutineCreate.model_fields))
            routine = Routine.model_validate(_routine(row.data).model_dump() | body)
            if not routine.active:
                raise APIError(ErrorCode.INVALID_TRANSITION)
            self._validate_schedule(tx, scope, access, routine)
            _reschedule(tx, row, routine, _now())
            _audit(tx, scope, actor, "updateRoutine", routine_id)
            return routine

    def deactivate_routine(self, actor, family_id, profile_id, routine_id, *, revision=None) -> None:
        with self._family(actor, family_id, write=True, revision=revision) as ctx:
            tx, scope, member, _ = ctx
            access = self._profile_access(tx, scope, member, actor, profile_id)
            access.require_routine_deactivation()
            row = _get(tx, _key(scope, "routine", routine_id, profile_id))
            routine = _routine(row.data)
            if routine.active:
                routine.active = False
                _reschedule(tx, row, routine, _now())
                _audit(tx, scope, actor, "deactivateRoutine", routine_id)

    def generate_occurrences(
        self, scope: FamilyScope, profile_id: ResourceId, routine_id: ResourceId, through: date
    ) -> int:
        """Trusted job only. Extend the schedule through an inclusive profile date."""
        if scope.demo and not self.demo_enabled:
            return 0
        with self.repository.transaction() as tx:
            profile = _get(tx, _key(scope, "profile", profile_id, profile_id))
            row = _get(tx, _key(scope, "routine", routine_id, profile_id))
            routine = _routine(row.data)
            if not routine.active or profile.data["consent_status"] != "granted":
                return 0
            if routine.timezone != profile.data["timezone"]:
                raise WriteConflict("Profile timezone changed")
            last = date.fromisoformat(row.data["through"]) if row.data["through"] else None
            if last and last >= through:
                return 0
            after = datetime.fromisoformat(row.data["starts_after"])
            if last:
                boundary = datetime.combine(last + timedelta(days=1), datetime.min.time(),
                                            ZoneInfo(routine.timezone))
                after = max(after, boundary.astimezone(UTC) - timedelta(microseconds=1))
            count = _reconcile(tx, scope, routine, after, through)
            tx.put(row.key, row.data | {"through": through.isoformat()}, expected_token=row.token)
            return count

    def mark_unconfirmed(self, scope: FamilyScope, profile_id: ResourceId, task_id: ResourceId,
                         *, transaction: Transaction | None = None) -> bool:
        """Trusted job only. Re-read the candidate and its original grace period."""
        if scope.demo and not self.demo_enabled:
            return False
        with nullcontext(transaction) if transaction is not None else self.repository.transaction() as tx:
            row = _get(tx, _key(scope, "task", task_id, profile_id))
            task = row.data
            profile = _get(tx, _key(scope, "profile", profile_id, profile_id))
            if (profile.data["consent_status"] != "granted" or task.get("superseded")
                    or task["status"] != "pending"):
                return False
            now = _now()
            elapsed = now - datetime.fromisoformat(task["due_at"])
            if elapsed.total_seconds() < task["grace_minutes"] * 60:
                return False
            _task_transition(tx, row, "unconfirmed", now)
            return True

    def list_tasks(
        self, actor, family_id, day: date, page: Query, *, profile_id=None
    ) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            profiles = {}

            def visible():
                for row in _rows(tx.list_records, scope, "task", profile_id=profile_id):
                    task, pid = row.data, row.key.profile_id
                    if task.get("superseded"):
                        continue
                    if pid not in profiles:
                        profiles[pid] = self._profile_access(tx, scope, member, actor, pid)
                    access = profiles[pid]
                    due = datetime.fromisoformat(task["due_at"])
                    if due.astimezone(ZoneInfo(access.profile.timezone)).date() != day:
                        continue
                    view = _task_view(access, task)
                    if view is not None:
                        yield due.isoformat(timespec="microseconds") + task["task_id"], view

            return self._page(actor, scope, ["tasks", day.isoformat(), profile_id],
                              page, visible(), descending=True)

    def complete_task(
        self, actor, family_id, task_id, body, *, idempotency_key, revision=None
    ) -> Document:
        return self._act(actor, family_id, task_id, body, "complete", revision, idempotency_key)

    def skip_task(self, actor, family_id, task_id, body, *, revision=None) -> Document:
        return self._act(actor, family_id, task_id, body, "skip", revision, None)

    def _act(self, actor, family_id, task_id, body, action, revision, key):
        with self._family(actor, family_id) as (tx, scope, member, _):
            # The public task path has no profile ID. Resolve it only within
            # this family/revision, then authorize the stored profile.
            row = next((r for r in _rows(tx.list_records, scope, "task")
                        if r.key.record_id == task_id), None)
            if row is None:
                _missing()
            task = row.data
            access = self._profile_access(tx, scope, member, actor, row.key.profile_id)
            access.require_resource(task["family_id"], task["profile_id"])
            if not access.allows("task.read"):
                _missing()
            access.require("task." + action, assigned_user_id=task["assigned_user_id"])
            _check_revision(scope, revision)
            required = ("expected_version", "note") if action == "skip" else ("expected_version",)
            _fields(body, set(required), required)
            version = body["expected_version"]
            if type(version) is not int or version < 1:
                _invalid()
            if action == "skip":
                TypeAdapter(NonBlank).validate_python(body["note"])
            else:
                if key is None:
                    raise APIError(ErrorCode.IDEMPOTENCY_KEY_REQUIRED)
                replay_key = ReplayKey(actor=actor.subject, operation="completeTask",
                                       key=key, scope=scope, target_id=task_id)
                fingerprint = hashlib.sha256(str(version).encode()).hexdigest()
                previous = tx.get_replay(replay_key)
                if previous:
                    if previous.fingerprint != fingerprint:
                        raise APIError(ErrorCode.IDEMPOTENCY_CONFLICT)
                    if previous.status is None:
                        raise APIError(ErrorCode.IDEMPOTENCY_IN_PROGRESS)
                    # C07: version advancement alone cannot invalidate a replay.
                    # Refuse if the saved result would now disclose different data.
                    current = _task_view(access, task)
                    if not current or (current | {"version": previous.body["version"]}) != previous.body:
                        _missing()
                    return previous.body

            if task.get("superseded"):
                raise APIError(ErrorCode.TASK_SUPERSEDED)
            if version != task["version"]:
                raise APIError(ErrorCode.STALE_VERSION)
            if task["status"] not in ("pending", "unconfirmed"):
                raise APIError(ErrorCode.INVALID_TRANSITION)
            now = _now()
            saved = _task_transition(tx, row, action, now, actor, body.get("note"))
            result = _task_view(access, saved)
            if result is None:
                _missing()  # Roll back the entire write if the response is unsafe.
            if action == "complete":
                tx.put_replay(replay_key, Replay(
                    fingerprint=fingerprint, status=200, body=result,
                    expires_at=_utc(now + timedelta(days=1)),
                ))
            _audit(tx, scope, actor, action + "Task", task_id)
            return result
