"""Reproducible fictional SilentSense inputs, independent of detection results."""

from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from random import Random
from typing import Literal
from uuid import NAMESPACE_URL, uuid5
from zoneinfo import ZoneInfo

from app.intelligence.baselines import BaselineRequest, Window, WindowTotal
from app.repositories.base import Document, FamilyScope, Record, RecordKey
from app.schemas import InsightMetric, ProfileType


@dataclass(frozen=True, slots=True)
class Scenario:
    name: str
    request: BaselineRequest
    history: tuple[WindowTotal, ...]
    current: WindowTotal | None
    indoor: Document | None
    expected_status: Literal["comparable", "unconfirmed", "insufficient_history"]
    expected_flags: tuple[str, ...]

    @property
    def totals(self) -> tuple[WindowTotal, ...]:
        return self.history if self.current is None else (*self.history, self.current)


def _stamp(value: datetime) -> str:
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _window(day: date) -> Window:
    start = datetime.combine(day, time(14), tzinfo=ZoneInfo("Asia/Kolkata"))
    return Window(start=start.astimezone(UTC), end=(start + timedelta(hours=2)).astimezone(UTC))


def scenarios(
    split: Literal["development", "evaluation"] = "development", *, seed: int = 2026,
) -> tuple[Scenario, ...]:
    """Build fresh records in time order. Evaluation history starts after development."""
    first_day = {"development": date(2026, 11, 12), "evaluation": date(2026, 12, 10)}[split]
    cases: list[Scenario] = []

    def add(
        name: str, value: int | None, *, metric: InsightMetric = "activity_steps",
        profile: ProfileType = "elderly", days: int = 14, flat: bool = False,
        cold: bool = False, flag: str | None = None,
    ) -> None:
        prefix = f"kushal/silentsense/{seed}/{split}/{name}"
        rng = Random(prefix)

        def identifier(label: str) -> str:
            return str(uuid5(NAMESPACE_URL, f"{prefix}/{label}"))

        scope = FamilyScope(family_id=identifier("family"))
        pid = identifier("profile")
        day = first_day + timedelta(days=len(cases))
        window = _window(day)
        request = BaselineRequest(
            scope=scope, profile_id=pid, profile_type=profile, metric=metric,
            timezone="Asia/Kolkata", current=window, as_of=window.end + timedelta(minutes=1),
        )
        unit, center, noise = ("steps", 1200, 60) if metric == "activity_steps" else (
            "minutes", 75, 4,
        )

        def total(period: Window, amount: int) -> WindowTotal:
            oid = identifier(_stamp(period.end))
            key = RecordKey(scope=scope, profile_id=pid, kind="observation", record_id=oid)
            data = {
                "family_id": scope.family_id, "profile_id": pid, "observation_id": oid,
                "observation_type": metric, "value": amount, "unit": unit,
                "occurred_at": _stamp(period.end), "created_at": _stamp(period.end),
                "recorded_by": "fictional-meera", "source": "simulated",
            }
            return WindowTotal(Record(key=key, token=identifier(oid), data=data), period, True)

        history = tuple(
            total(_window(day - timedelta(days=offset)),
                  center if flat else center + rng.randint(-noise, noise))
            for offset in range(days, 0, -1)
        )
        current = total(window, value) if value is not None else None
        indoor = None
        if cold:
            indoor = {
                "family_id": scope.family_id, "profile_id": pid,
                "reading_id": identifier("indoor"), "location_scope": "indoor",
                "source": "simulated", "temp_c": 12.0, "observed_at": _stamp(window.end),
                "freshness": "available",
            }
        status = "unconfirmed" if value is None else (
            "insufficient_history" if days < 7 else "comparable"
        )
        cases.append(Scenario(name, request, history, current, indoor, status,
                              (flag,) if flag else ()))

    add("normal_activity", 1180)
    add("missing_activity", None)
    add("missing_with_sparse_history", None, days=3)
    add("cold_start", 250, days=6)
    add("recorded_zero", 0, days=7, flag="LOW_RECORDED_ACTIVITY")
    add("flat_history", 1199, flat=True)
    add("unusual_activity", 350, flag="LOW_RECORDED_ACTIVITY")
    add("cold_normal_activity", 1200, cold=True)
    add("winter_routine_deviation", 300, cold=True, flag="LOW_RECORDED_ACTIVITY")
    add("normal_baby_sleep", 74, metric="sleep_minutes", profile="baby")
    add("short_baby_sleep", 30, metric="sleep_minutes", profile="baby",
        flag="LOW_RECORDED_SLEEP")
    add("short_elderly_sleep", 35, metric="sleep_minutes", flag="LOW_RECORDED_SLEEP")
    return tuple(cases)
