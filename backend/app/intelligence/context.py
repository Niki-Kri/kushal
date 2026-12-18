"""Group visible SilentSense, check-in and WinterShield evidence for one window.

Use profile and authorization snapshots from the same active transaction. Supply
only records the caller may see. Recompute before disclosure when grants change.
This module does not transition tasks, write alerts or send notifications.
"""

import hashlib
import json
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal

from pydantic import ConfigDict, Field, FiniteFloat, TypeAdapter, ValidationError

from ..core.permissions import ProfileAccess
from ..repositories.base import FamilyScope, Record
from ..schemas import APIModel, EvidenceReference, Instant, ResourceId
from ..services.weather import WeatherService
from .anomaly import RULE_VERSION, AnomalyRules, DeviationFlag, evaluate_anomaly
from .baselines import BaselineRequest, Window, WindowTotal, _instant_key, _utc_key


CONTEXT_VERSION = f"context-v1/{RULE_VERSION}"
_INSTANT = TypeAdapter(Instant)
_ID = TypeAdapter(ResourceId)


class ContextRules(APIModel):
    """Operational demo settings for a recorded indoor temperature in Celsius."""

    model_config = ConfigDict(frozen=True)
    indoor_threshold_c: FiniteFloat = 16.0
    anomaly: AnomalyRules = Field(default_factory=AnomalyRules)


@dataclass(frozen=True, slots=True)
class ContextSignal:
    code: DeviationFlag | Literal["CHECK_IN_NOT_RECORDED", "INDOOR_CONTEXT"]
    evidence: tuple[EvidenceReference, ...]
    indoor_source: Literal["manual", "simulated"] | None = None


@dataclass(frozen=True, slots=True)
class ContextGroup:
    """Private candidate for explanation and deduplication, never an API response."""

    scope: FamilyScope
    profile_id: ResourceId
    window: Window
    signals: tuple[ContextSignal, ...]
    priority: Literal["review", "follow_up"]
    rule_version: str = CONTEXT_VERSION

    @property
    def dedupe_key(self) -> str:
        # New evidence or a different authorized view must not create a second
        # alert for the same household, profile, demo revision and UTC interval.
        identity = [
            "context_follow_up", self.scope.model_dump(), self.profile_id,
            _utc_key(self.window.start), _utc_key(self.window.end),
        ]
        payload = json.dumps(identity, sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(payload.encode()).hexdigest()


def _unconfirmed_check_in(
    row: Record, scope: FamilyScope, profile_id: ResourceId, window: Window, now: datetime,
) -> bool:
    """Use the scheduler's recorded transition and original occurrence snapshot."""
    key, task = row.key, row.data
    if (key.kind != "task" or key.scope != scope or key.profile_id != profile_id
            or task.get("family_id") != scope.family_id or task.get("profile_id") != profile_id
            or task.get("task_id") != key.record_id or task.get("superseded")
            or task.get("status") != "unconfirmed" or task.get("completed_at") is not None
            or task.get("completed_by") is not None):
        return False
    summary = task.get("routine_summary")
    history, grace = task.get("history"), task.get("grace_minutes")
    if not isinstance(summary, dict) or summary.get("routine_type") != "check_in":
        return False
    if type(grace) is not int or grace < 0 or not isinstance(history, list) or len(history) != 1:
        return False
    entry = history[0]
    if (not isinstance(entry, dict) or entry.get("action") != "unconfirmed"
            or entry.get("resulting_status") != "unconfirmed" or entry.get("actor_id") is not None
            or entry.get("actor_redacted") is not False):
        return False
    try:
        _ID.validate_python(key.record_id)
        due = _INSTANT.validate_python(task.get("due_at"))
        marked = _INSTANT.validate_python(entry.get("performed_at"))
    except ValidationError:
        return False
    if not _utc_key(window.start) <= _instant_key(due) < _utc_key(window.end):
        return False
    if _instant_key(marked) > _utc_key(now):
        return False
    # Grace is in whole minutes. Compare fractional seconds separately at the
    # exact boundary, since datetime truncates fractions after six digits.
    elapsed = datetime.fromisoformat(marked[:19]) - datetime.fromisoformat(due[:19])
    seconds = elapsed.days * 86400 + elapsed.seconds
    if seconds == grace * 60:
        return _instant_key(marked)[19:] >= _instant_key(due)[19:]
    return seconds > grace * 60


def _indoor_context(
    rows: Iterable[Record], scope: FamilyScope, access: ProfileAccess, window: Window,
    now: datetime, weather: WeatherService, threshold: float,
) -> ContextSignal | None:
    # Select the newest eligible indoor reading before applying the threshold.
    # A newer warm reading must supersede an older cold one.
    latest = None
    start, end = _utc_key(window.start), _utc_key(window.end)
    for row in rows:
        reading = weather.reading_view(scope, access, row, now=now)
        if reading is None or reading["location_scope"] != "indoor":
            continue
        stamp = _instant_key(reading["observed_at"])
        if not start < stamp <= end:
            continue
        # A backdated entry was unavailable to an earlier evaluation.
        if "created_at" in row.data:
            try:
                created = _instant_key(_INSTANT.validate_python(row.data["created_at"]))
            except ValidationError:
                continue
            if not stamp <= created <= _utc_key(now):
                continue
        order = (stamp, reading["reading_id"])
        if latest is None or order > latest[0]:
            latest = (order, reading)
    if latest is None:
        return None
    reading = latest[1]
    if reading["freshness"] != "available" or reading["temp_c"] > threshold:
        return None
    evidence = EvidenceReference(type="environment", id=reading["reading_id"])
    return ContextSignal("INDOOR_CONTEXT", (evidence,), reading["source"])


def evaluate_context(
    profile: Record, access: ProfileAccess, window: Window, *, as_of: datetime,
    totals: Iterable[WindowTotal] = (), tasks: Iterable[Record] = (),
    readings: Iterable[Record] = (), rules: ContextRules | None = None,
    weather: WeatherService | None = None,
) -> ContextGroup | None:
    """Evaluate one completed window using the stored profile type and timezone."""
    scope, pid = profile.key.scope, profile.key.record_id
    access.require_resource(scope.family_id, pid)
    access.require("alert.read")
    if (profile.key.kind != "profile" or profile.key.profile_id != pid
            or profile.data.get("family_id") != scope.family_id
            or profile.data.get("profile_id") != pid
            or profile.data.get("consent_status") != "granted"):
        return None
    if as_of.utcoffset() is None:
        raise ValueError("Context evaluation requires a timezone-aware clock")
    now = as_of.astimezone(UTC)
    if window.end.astimezone(UTC) > now:
        return None

    rules = rules or ContextRules()
    signals = []
    if access.allows("insight.read") and access.allows("observation.read"):
        # Evaluate each eligible metric from the same snapshot. Never accept
        # precomputed flags from a different caller, profile or demo revision.
        observations = tuple(totals)
        profile_type = profile.data["profile_type"]
        metrics = (
            ("activity_steps", "sleep_minutes") if profile_type == "elderly" else ("sleep_minutes",)
        )
        for metric in metrics:
            request = BaselineRequest(
                scope=scope, profile_id=pid, profile_type=profile_type,
                timezone=profile.data["timezone"], metric=metric, current=window, as_of=now,
            )
            result = evaluate_anomaly(request, observations, rules=rules.anomaly)
            for flag in result.flags:
                refs = tuple(
                    EvidenceReference(type="observation", id=oid) for oid in result.evidence_ids
                )
                signals.append(ContextSignal(flag, refs))

    check_ins = set()
    if access.allows("task.read"):
        check_ins = {
            row.key.record_id for row in tasks
            if _unconfirmed_check_in(row, scope, pid, window, now)
        }
        if check_ins:
            refs = tuple(EvidenceReference(type="task", id=tid) for tid in sorted(check_ins))
            signals.append(ContextSignal("CHECK_IN_NOT_RECORDED", refs))

    # Indoor context supports a routine concern. It cannot trigger one alone.
    if not signals:
        return None
    if access.allows("environment.read"):
        indoor = _indoor_context(
            readings, scope, access, window, now, weather or WeatherService(),
            rules.indoor_threshold_c,
        )
        if indoor is not None:
            signals.append(indoor)
    priority = "follow_up" if check_ins or len(signals) > 1 else "review"
    return ContextGroup(scope, pid, window, tuple(signals), priority)
