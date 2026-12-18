"""B09 regression tests for authorized window totals and SilentSense flags."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
import yaml
from jsonschema import Draft202012Validator, FormatChecker
from pydantic import ValidationError

from app.intelligence.anomaly import AnomalyRules, DeviationThreshold, evaluate_anomaly
from app.intelligence.baselines import BaselineRequest, Window, calculate_baseline
from app.repositories.base import DemoRevision
from tests.silentsense_fixtures import scenarios


DEVELOPMENT = scenarios()
EVALUATION = scenarios("evaluation")
CASES = {case.name: case for case in DEVELOPMENT}


@pytest.fixture(scope="module")
def schemas():
    path = Path(__file__).resolve().parents[2] / "docs" / "openapi.yaml"
    components = yaml.safe_load(path.read_text(encoding="utf-8"))["components"]
    return {
        name: Draft202012Validator(
            {"components": components, "$ref": f"#/components/schemas/{name}"},
            format_checker=FormatChecker(),
        )
        for name in ("Observation", "EnvironmentReading", "Insight")
    }


def _data(total, **changes):
    record = replace(total.record, data=total.record.data | changes)
    return replace(total, record=record)


def _move(total, start):
    period = Window(start=start, end=start + timedelta(hours=2))
    stamp = period.end.isoformat().replace("+00:00", "Z")
    return replace(_data(total, occurred_at=stamp, created_at=stamp), window=period)


def test_reproducible_disjoint_periods():
    assert scenarios() == DEVELOPMENT
    assert scenarios("evaluation") == EVALUATION
    assert scenarios(seed=123) != DEVELOPMENT
    assert max(c.request.as_of for c in DEVELOPMENT) < min(
        total.window.start for c in EVALUATION for total in c.totals
    )
    ids = [t.record.key.record_id for c in DEVELOPMENT + EVALUATION for t in c.totals]
    assert len(ids) == len(set(ids))


@pytest.mark.parametrize("case", [
    pytest.param(case, id=f"{split}-{case.name}")
    for split, cases in (("development", DEVELOPMENT), ("evaluation", EVALUATION))
    for case in cases
])
def test_scenario_and_contract(case, schemas):
    for total in case.totals:
        schemas["Observation"].validate(total.record.data)
    if case.indoor is not None:
        schemas["EnvironmentReading"].validate(case.indoor)
        assert case.indoor["profile_id"] == case.request.profile_id

    result = evaluate_anomaly(case.request, case.totals)
    assert result == evaluate_anomaly(case.request, reversed(case.totals))
    insight = result.as_insight()
    schemas["Insight"].validate(insight)
    assert insight["status"] == case.expected_status
    assert insight["flags"] == list(case.expected_flags)
    assert insight["valid_prior_records"] == len(case.history)
    assert insight["missing_data"] is (case.current is None)
    assert insight["observed_value"] == (
        None if case.current is None else case.current.record.data["value"]
    )
    expected = reversed(case.totals) if case.expected_status == "comparable" else ()
    assert insight["evidence"] == [
        {"type": "observation", "id": t.record.key.record_id} for t in expected
    ]


@pytest.mark.parametrize("value, flagged", [(40, True), (41, False), (150, False)])
def test_median_and_mad_boundary(value, flagged):
    case = CASES["recorded_zero"]
    history = [_data(t, value=v) for t, v in zip(case.history, range(70, 140, 10), strict=True)]
    result = evaluate_anomaly(case.request, [*history, _data(case.current, value=value)])
    assert result.comparison.baseline == 100
    assert result.comparison.mad == result.comparison.spread == 20
    assert bool(result.flags) is flagged


def test_flat_history_relative_threshold_and_custom_rules():
    case = CASES["flat_history"]
    rows = (*case.history, _data(case.current, value=960))
    result = evaluate_anomaly(case.request, rows)
    assert result.comparison.mad == 0
    assert result.comparison.spread == case.request.steps_floor
    assert result.flags == ("LOW_RECORDED_ACTIVITY",)
    assert not evaluate_anomaly(case.request, (*case.history, _data(case.current, value=961))).flags
    rules = AnomalyRules(activity_steps=DeviationThreshold(minimum_fraction=0.25))
    assert not evaluate_anomaly(case.request, rows, rules=rules).flags


@pytest.mark.parametrize("multiple", [0, -1, float("nan"), float("inf"), True])
def test_invalid_thresholds(multiple):
    with pytest.raises(ValidationError):
        DeviationThreshold(spread_multiple=multiple)


@pytest.mark.parametrize("change", [
    {"profile_type": "baby"}, {"lookback_days": 6}, {"lookback_days": 15},
    {"steps_floor": 0}, {"timezone": "invalid"},
])
def test_invalid_baseline_requests(change):
    with pytest.raises(ValidationError):
        BaselineRequest.model_validate(CASES["normal_activity"].request.model_dump() | change)


@pytest.mark.parametrize("changes", [
    {"unit": "minutes"}, {"observation_type": "sleep_minutes"}, {"source": "unknown"},
    {"value": True}, {"value": -1}, {"value": float("inf")}, {"value": 2**53},
    {"created_at": "2099-01-01T00:00:00Z"}, {"occurred_at": "invalid"},
    {"family_id": CASES["cold_start"].request.scope.family_id},
    {"profile_id": CASES["cold_start"].request.profile_id},
])
def test_invalid_history_cannot_supply_seventh_record(changes):
    case = CASES["recorded_zero"]
    rows = [_data(case.history[0], **changes), *case.totals[1:]]
    result = evaluate_anomaly(case.request, rows)
    assert result.comparison.valid_prior_records == 6
    assert result.comparison.status == "insufficient_history"
    assert not result.flags and not result.evidence_ids


def test_wrong_storage_scope_is_excluded_even_with_matching_payload():
    case = CASES["recorded_zero"]
    original = case.history[0]
    other = CASES["cold_start"].request
    demo = DemoRevision(session_id=other.profile_id, revision=1)
    for change in (
        {"scope": other.scope}, {"profile_id": other.profile_id},
        {"scope": case.request.scope.model_copy(update={"demo": demo})},
    ):
        key = original.record.key.model_copy(update=change)
        wrong = replace(original, record=replace(original.record, key=key))
        assert calculate_baseline(case.request, [wrong, *case.totals[1:]]).valid_prior_records == 6


def test_overlapping_duplicate_and_incomplete_windows():
    case = CASES["normal_activity"]
    first, second, *rest = case.totals
    overlap = _move(first, second.window.start - timedelta(minutes=30))
    assert calculate_baseline(case.request, [overlap, second, *rest]).valid_prior_records == 12
    assert calculate_baseline(case.request, [first, *case.totals]).valid_prior_records == 13
    incomplete = replace(case.current, complete=False)
    result = evaluate_anomaly(case.request, [*case.history, incomplete])
    assert result.comparison.missing_data and not result.flags


def test_lookback_and_future_cutoff():
    case = CASES["normal_activity"]
    request = case.request.model_copy(update={"lookback_days": 7})
    expected = calculate_baseline(request, case.totals)
    assert expected.valid_prior_records == 7
    future = _move(case.history[0], request.current.start + timedelta(days=1))
    assert calculate_baseline(request, [future, *case.totals[1:]]) == expected
    cutoff = request.as_of.strftime("%Y-%m-%dT%H:%M:%S")
    late = _data(case.current, created_at=cutoff + ".0000001Z")
    assert calculate_baseline(request, [*case.history, late]).missing_data


def test_equivalent_local_hours_across_daylight_saving():
    case = CASES["normal_activity"]
    # 09:00 in New York shifts from 14:00 UTC to 13:00 UTC on March 8.
    current = _move(case.current, datetime(2026, 3, 9, 13, tzinfo=UTC))
    prior = _move(case.history[0], datetime(2026, 3, 7, 14, tzinfo=UTC))
    wrong_hour = _move(case.history[1], datetime(2026, 3, 6, 13, tzinfo=UTC))
    request = case.request.model_copy(update={
        "timezone": "America/New_York", "current": current.window, "as_of": current.window.end,
    })
    result = calculate_baseline(request, [prior, wrong_hour, current])
    assert result.prior_ids == (prior.record.key.record_id,)
