"""Recompute bounded comparisons using only server-attested observation intervals."""

from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import Field

from ..intelligence.anomaly import evaluate_anomaly
from ..intelligence.baselines import BaselineRequest
from ..schemas import APIModel, ErrorResponse, EvidenceReference, InsightMetric, Instant, ResourceId
from ..services import care
from .families import Actor, Service, _private_response


class Period(APIModel):
    start: Instant
    end: Instant


class Insight(APIModel):
    metric: InsightMetric
    observed_value: float | None
    baseline: float | None
    unit: Literal["steps", "minutes"]
    comparison_period: Period
    valid_prior_records: int = Field(ge=0, le=14)
    evidence: list[EvidenceReference]
    missing_data: bool
    status: Literal["insufficient_history", "unconfirmed", "comparable"]
    flags: list[str]


class Insights(APIModel):
    items: list[Insight]


router = APIRouter(tags=["Insights"], dependencies=[Depends(_private_response)],
                   responses={n: {"model": ErrorResponse} for n in (400,401,403,404,422,429,500,503)})


@router.get("/families/{family_id}/profiles/{profile_id}/insights",
            operation_id="getInsights", response_model=Insights)
def get_insights(family_id: ResourceId, profile_id: ResourceId, actor: Actor, service: Service):
    with service._family(actor, family_id) as (tx, scope, member, _):
        access = service._profile_access(tx, scope, member, actor, profile_id)
        access.require("insight.read")
        access.require("observation.read")
        now = care._now()
        # Only the simulator supplies validated two-hour totals. Manual points
        # alone establish neither full coverage nor a zero measurement.
        if not scope.demo:
            return {"items": []}
        coverage = care.simulated_totals(tx, scope, profile_id, now)
        items = []
        for metric in ("activity_steps", "sleep_minutes"):
            if metric == "activity_steps" and access.profile.profile_type != "elderly":
                continue
            totals = [t for t in coverage if t.record.data["observation_type"] == metric]
            if totals:
                request = BaselineRequest(
                    scope=scope, profile_id=profile_id, profile_type=access.profile.profile_type,
                    timezone=access.profile.timezone, metric=metric, as_of=now,
                    current=max((t.window for t in totals), key=lambda w: w.end),
                )
                items.append(evaluate_anomaly(request, totals).as_insight())
        return {"items": items}
