"""Deterministic, non-clinical explanations for the current viewer."""

from collections.abc import Iterable
from datetime import datetime
from typing import Literal

from pydantic import Field

from ..core.permissions import ProfileAccess
from ..repositories.base import Record
from ..schemas import APIModel, EvidenceReference, NonBlank
from ..services.weather import WeatherService
from .baselines import Window, WindowTotal
from .context import ContextRules, ContextSignal, evaluate_context


class AlertReason(APIModel):
    code: NonBlank
    message: NonBlank
    evidence: list[EvidenceReference] = Field(min_length=1)


class AlertExplanation(APIModel):
    """Public explanation fields shared by alert summaries and details."""

    type: Literal["context_follow_up"] = "context_follow_up"
    priority: Literal["review", "follow_up"]
    reasons: list[AlertReason] = Field(min_length=1)
    suggested_action: NonBlank


def _message(signal: ContextSignal) -> str:
    # Keep names, task titles, notes and other free text out of generated prose.
    if signal.code == "LOW_RECORDED_ACTIVITY":
        return "The recorded step count was lower than usual for this time period."
    if signal.code == "LOW_RECORDED_SLEEP":
        return "The recorded sleep duration was shorter than usual for this time period."
    if signal.code == "CHECK_IN_NOT_RECORDED":
        if len(signal.evidence) == 1:
            return "The scheduled check-in was still unconfirmed when its grace period ended."
        return "The scheduled check-ins were still unconfirmed when their grace periods ended."
    if signal.code == "INDOOR_CONTEXT":
        if signal.indoor_source == "simulated":
            return "A simulated indoor temperature was at or below the configured demo threshold."
        if signal.indoor_source == "manual":
            return "A manually recorded indoor temperature was at or below the configured threshold."
    raise ValueError("Unsupported context signal or source")


def explain_context(
    profile: Record, access: ProfileAccess, window: Window, *, as_of: datetime,
    totals: Iterable[WindowTotal] = (), tasks: Iterable[Record] = (),
    readings: Iterable[Record] = (), rules: ContextRules | None = None,
    weather: WeatherService | None = None,
) -> AlertExplanation | None:
    """Recompute from authorized records in the caller's active transaction.

    Never reuse another viewer's reasons or priority. Omit the entire alert
    from the viewer's results if no supported concern remains.
    """
    group = evaluate_context(
        profile, access, window, as_of=as_of, totals=totals, tasks=tasks,
        readings=readings, rules=rules, weather=weather,
    )
    if group is None:
        return None

    reasons = [
        AlertReason(code=signal.code, message=_message(signal), evidence=list(signal.evidence))
        for signal in group.signals
    ]
    action = (
        "Check in with the person or their caregiver."
        if group.priority == "follow_up"
        else "Review the recorded totals with the person or their caregiver."
    )
    return AlertExplanation(priority=group.priority, reasons=reasons, suggested_action=action)
