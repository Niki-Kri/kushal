"""SilentSense v1 comparisons for authorized observation windows.

These configurable demo rules describe recorded totals only. The caller must
recompute with currently visible inputs before disclosing any derived result.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from math import isfinite
from typing import Literal

from pydantic import ConfigDict, Field

from ..schemas import APIModel, InsightMetric
from .baselines import BaselineRequest, BaselineResult, Window, WindowTotal, calculate_baseline


RULE_VERSION = "silentsense-v1"
type DeviationFlag = Literal["LOW_RECORDED_ACTIVITY", "LOW_RECORDED_SLEEP"]


class DeviationThreshold(APIModel):
    """Require both a relative drop and a drop beyond ordinary variation."""

    model_config = ConfigDict(frozen=True)
    minimum_fraction: float = Field(default=0.20, gt=0, le=1, allow_inf_nan=False)
    spread_multiple: float = Field(default=3.0, gt=0, allow_inf_nan=False)


class AnomalyRules(APIModel):
    model_config = ConfigDict(frozen=True)
    activity_steps: DeviationThreshold = Field(default_factory=DeviationThreshold)
    sleep_minutes: DeviationThreshold = Field(default_factory=DeviationThreshold)


def _utc(value: datetime) -> str:
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


@dataclass(frozen=True, slots=True)
class AnomalyResult:
    metric: InsightMetric
    period: Window
    comparison: BaselineResult
    flags: tuple[DeviationFlag, ...]
    rule_version: str = RULE_VERSION

    @property
    def evidence_ids(self) -> tuple[str, ...]:
        """Current observation first, followed by comparable days newest first."""
        result = self.comparison
        if result.status != "comparable" or result.current_id is None:
            return ()
        return (result.current_id, *result.prior_ids)

    def as_insight(self) -> dict:
        """Project the OpenAPI Insight fields without internal rule settings."""
        result = self.comparison
        return {
            "metric": self.metric,
            "unit": "steps" if self.metric == "activity_steps" else "minutes",
            "comparison_period": {"start": _utc(self.period.start), "end": _utc(self.period.end)},
            "observed_value": result.observed_value,
            "baseline": result.baseline,
            "valid_prior_records": result.valid_prior_records,
            "missing_data": result.missing_data,
            "status": result.status,
            "flags": list(self.flags),
            "evidence": [{"type": "observation", "id": rid} for rid in self.evidence_ids],
        }


def _low_recorded_total(result: BaselineResult, threshold: DeviationThreshold) -> bool:
    if result.status != "comparable":
        return False
    center, observed, spread = result.baseline, result.observed_value, result.spread
    if center is None or observed is None or spread is None:
        return False
    if not (0 <= observed < center and spread > 0):
        return False

    # A relative minimum prevents tiny changes from triggering on flat history.
    # The baseline engine already substitutes the metric floor for zero MAD.
    drop = center - observed
    variation = threshold.spread_multiple * spread
    return (
        isfinite(drop) and isfinite(variation)
        and drop >= center * threshold.minimum_fraction
        and drop >= variation
    )


def evaluate_anomaly(
    request: BaselineRequest, totals: Iterable[WindowTotal], *, rules: AnomalyRules | None = None,
) -> AnomalyResult:
    """Evaluate one metric without storing records or dispatching alerts."""
    rules = rules or AnomalyRules()
    comparison = calculate_baseline(request, totals)
    flag: DeviationFlag
    if request.metric == "activity_steps":
        threshold, flag = rules.activity_steps, "LOW_RECORDED_ACTIVITY"
    else:
        threshold, flag = rules.sleep_minutes, "LOW_RECORDED_SLEEP"
    flags = (flag,) if _low_recorded_total(comparison, threshold) else ()
    return AnomalyResult(request.metric, request.current, comparison, flags)
