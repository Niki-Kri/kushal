"""SilentSense baselines from authorized, comparable observation totals.

The caller checks insight and observation access and supplies coverage from
trusted context. An observation timestamp alone cannot establish coverage.
No reads, writes, alert decisions or implicit use of the system clock.
"""

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from statistics import median
from typing import Literal, Self
from zoneinfo import ZoneInfo

from pydantic import AwareDatetime, ConfigDict, Field, ValidationError, model_validator

from ..repositories.base import FamilyScope, Record
from ..schemas import APIModel, InsightMetric, Instant, ProfileType, ResourceId, Subject, Timezone


class Window(APIModel):
    """An absolute interval, normalized to UTC before duration comparisons."""

    model_config = ConfigDict(frozen=True)
    start: AwareDatetime
    end: AwareDatetime

    @model_validator(mode="after")
    def validate_duration(self) -> Self:
        if self.start.astimezone(UTC) >= self.end.astimezone(UTC):
            raise ValueError("Window start must precede its end")
        return self


@dataclass(frozen=True, slots=True)
class WindowTotal:
    """One scoped observation with independently established coverage."""

    record: Record
    window: Window
    complete: bool


class BaselineRequest(APIModel):
    scope: FamilyScope
    profile_id: ResourceId
    profile_type: ProfileType
    timezone: Timezone
    metric: InsightMetric
    current: Window
    as_of: AwareDatetime
    lookback_days: int = Field(default=14, ge=7, le=14)
    # Configurable demo spread floors, in the units of the respective metric.
    steps_floor: float = Field(default=1.0, gt=0, allow_inf_nan=False)
    minutes_floor: float = Field(default=1.0, gt=0, allow_inf_nan=False)

    @model_validator(mode="after")
    def validate_target(self) -> Self:
        if self.metric == "activity_steps" and self.profile_type != "elderly":
            raise ValueError("Activity steps require an elderly profile")
        zone = ZoneInfo(self.timezone)
        start, end = _local_bounds(self.current, zone)
        if not timedelta(0) < end - start <= timedelta(days=1):
            raise ValueError("Expected a positive window of at most one local day")
        return self


class _Measurement(APIModel):
    family_id: ResourceId
    profile_id: ResourceId
    observation_id: ResourceId
    recorded_by: Subject
    observation_type: InsightMetric
    unit: Literal["steps", "minutes"]
    source: Literal["manual", "sensor", "simulated"]
    occurred_at: Instant
    created_at: Instant
    # Keep integer totals exact when calculating floating-point deviations.
    value: int = Field(ge=0, le=2**53 - 1)


@dataclass(frozen=True, slots=True)
class BaselineResult:
    status: Literal["unconfirmed", "insufficient_history", "comparable"]
    observed_value: int | None
    baseline: float | None
    mad: float | None
    spread: float | None
    valid_prior_records: int
    current_id: str | None
    prior_ids: tuple[str, ...]

    @property
    def missing_data(self) -> bool:
        return self.observed_value is None


def _local_bounds(window: Window, zone: ZoneInfo) -> tuple[datetime, datetime]:
    return (
        window.start.astimezone(zone).replace(tzinfo=None),
        window.end.astimezone(zone).replace(tzinfo=None),
    )


def _instant_key(stamp: str) -> str:
    # Instant permits fractions beyond datetime's microsecond precision.
    raw = stamp[:-1].upper()
    return raw.rstrip("0").rstrip(".") if "." in raw else raw


def _utc_key(value: datetime) -> str:
    return _instant_key(value.astimezone(UTC).isoformat().replace("+00:00", "Z"))


def _measurement(
    total: WindowTotal, request: BaselineRequest, cutoff: datetime,
) -> _Measurement | None:
    key = total.record.key
    if (key.kind != "observation" or key.scope != request.scope
            or key.profile_id != request.profile_id):
        return None
    try:
        data = _Measurement.model_validate(total.record.data)
    except ValidationError:
        return None
    unit = "steps" if request.metric == "activity_steps" else "minutes"
    if (data.family_id != request.scope.family_id or data.profile_id != request.profile_id
            or data.observation_id != key.record_id or data.observation_type != request.metric
            or data.unit != unit):
        return None
    occurred = _instant_key(data.occurred_at)
    created = _instant_key(data.created_at)
    start = _utc_key(total.window.start)
    end = _utc_key(total.window.end)
    if not (start <= occurred <= end <= created <= _utc_key(cutoff)):
        return None
    return data


def calculate_baseline(
    request: BaselineRequest, totals: Iterable[WindowTotal],
) -> BaselineResult:
    """Compare one local window with the same hours on recent calendar days.

    Require matching elapsed duration too, so a DST transition cannot make
    a shorter or longer period look like a change in recorded behavior.
    """
    zone = ZoneInfo(request.timezone)
    local_start, local_end = _local_bounds(request.current, zone)
    current_start = request.current.start.astimezone(UTC)
    current_end = request.current.end.astimezone(UTC)
    cutoff = request.as_of.astimezone(UTC)
    candidates = []
    for total in totals:
        data = _measurement(total, request, cutoff)
        if data is None:
            continue
        start = total.window.start.astimezone(UTC)
        end = total.window.end.astimezone(UTC)
        candidates.append((start, end, total.complete, data))

    # Exclude both sides of an overlap, including repeated IDs and partial
    # coverage. Adjacent intervals sharing only an endpoint are independent.
    candidates.sort(key=lambda item: item[0])
    counts = Counter(item[3].observation_id for item in candidates)
    latest_end = None
    by_day: dict[int, _Measurement | None] = {}
    for index, (start, end, complete, data) in enumerate(candidates):
        overlaps = latest_end is not None and start < latest_end
        latest_end = max(latest_end, end) if latest_end else end
        if index + 1 < len(candidates) and candidates[index + 1][0] < end:
            overlaps = True
        if overlaps or complete is not True or counts[data.observation_id] != 1:
            continue
        if end - start != current_end - current_start:
            continue
        candidate_start = start.astimezone(zone).replace(tzinfo=None)
        candidate_end = end.astimezone(zone).replace(tzinfo=None)
        offset = (local_start.date() - candidate_start.date()).days
        if not 0 <= offset <= request.lookback_days:
            continue
        delta = timedelta(days=offset)
        if candidate_start + delta != local_start or candidate_end + delta != local_end:
            continue
        if offset == 0:
            if (start, end) != (current_start, current_end):
                continue
        elif end > current_start:
            continue
        # Two distinct UTC intervals can share local clock times at a DST fold.
        by_day[offset] = None if offset in by_day else data

    current = by_day.pop(0, None)
    history = [item for _, item in sorted(by_day.items()) if item is not None]
    ids = tuple(item.observation_id for item in history)
    if current is None:
        return BaselineResult("unconfirmed", None, None, None, None, len(ids), None, ids)
    if len(history) < 7:
        return BaselineResult("insufficient_history", current.value, None, None, None,
                              len(ids), current.observation_id, ids)

    center = float(median(item.value for item in history))
    mad = float(median(abs(item.value - center) for item in history))
    floor = request.steps_floor if request.metric == "activity_steps" else request.minutes_floor
    return BaselineResult("comparable", current.value, center, mad, mad or floor,
                          len(ids), current.observation_id, ids)
