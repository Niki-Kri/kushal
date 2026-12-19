"""Family-scoped alert queries and versioned follow-up actions under /api/v1."""

from typing import Annotated, Literal, Self

from fastapi import APIRouter, Depends
from pydantic import Field, RootModel, model_validator, with_config
from typing_extensions import NotRequired, TypedDict

from ..intelligence.explanations import AlertReason
from ..schemas import (
    APIModel, AlertStatus, ErrorResponse, Instant, NonBlank, Page, ResourceId, Subject,
)
from ..services.care import _ALERT_STEPS
from .families import Actor, Pagination, Revision, Service, _private_response


@with_config(extra="forbid", strict=True, hide_input_in_errors=True)
class _VersionedAction(TypedDict):
    expected_version: Annotated[int, Field(ge=1)]


class _Acknowledge(_VersionedAction):
    action: Literal["acknowledge"]
    note: NotRequired[NonBlank]


class _Assign(_VersionedAction):
    action: Literal["assign"]
    assigned_user_id: Subject


class _Resolve(_VersionedAction):
    action: Literal["resolve"]
    note: NonBlank


class _Dismiss(_VersionedAction):
    action: Literal["dismiss"]
    note: NonBlank


class AlertAction(RootModel[Annotated[
    _Acknowledge | _Assign | _Resolve | _Dismiss, Field(discriminator="action"),
]]):
    """The authenticated principal supplies the actor identity."""


class AlertSummary(APIModel):
    family_id: ResourceId
    profile_id: ResourceId
    alert_id: ResourceId
    type: NonBlank
    priority: Literal["review", "follow_up"]
    status: AlertStatus
    reasons: list[AlertReason] = Field(min_length=1)
    suggested_action: NonBlank
    assigned_user_id: Subject | None
    assignee_redacted: bool
    created_at: Instant
    updated_at: Instant
    version: int = Field(ge=1)

    @model_validator(mode="after")
    def validate_assignment(self) -> Self:
        if self.assignee_redacted and self.assigned_user_id is not None:
            raise ValueError("Restricted assignee must be hidden")
        assigned = self.assignee_redacted or self.assigned_user_id is not None
        if self.status != "dismissed" and assigned != (self.status in ("assigned", "resolved")):
            raise ValueError("Assignment does not match alert status")
        return self


class AlertSummaryPage(Page[AlertSummary]):
    actionable_count: int = Field(ge=0)


@with_config(extra="forbid", strict=True, hide_input_in_errors=True)
class AlertActionHistoryEntry(TypedDict):
    action: Literal["acknowledge", "assign", "resolve", "dismiss"]
    actor_id: Subject | None
    actor_redacted: bool
    assigned_user_id: NotRequired[Subject | None]
    assignee_redacted: bool
    performed_at: Instant
    resulting_status: AlertStatus
    note: NotRequired[NonBlank]


class AlertDetail(AlertSummary):
    history: list[AlertActionHistoryEntry]

    @model_validator(mode="after")
    def validate_history(self) -> Self:
        # CareService checks the original identities. Check the public projection
        # separately so a hidden identity cannot reappear in a different field.
        assignment = (self.assigned_user_id, self.assignee_redacted)
        target = (None, False)
        state = "new"
        for entry in self.history:
            state = _ALERT_STEPS.get(state, {}).get(entry["action"])
            if state != entry["resulting_status"]:
                raise ValueError("Invalid alert history transition")
            actor = (entry["actor_id"], entry["actor_redacted"])
            if (actor[0] is None) != actor[1]:
                raise ValueError("Invalid actor redaction")
            entry_target = (entry.get("assigned_user_id"), entry["assignee_redacted"])
            if entry["action"] == "assign":
                if entry_target == (None, False) or entry_target != assignment:
                    raise ValueError("Assignment history does not match the assignee")
                target = entry_target
            elif entry_target != (None, False):
                raise ValueError("Only assignment may specify a target")
            if entry["action"] == "resolve" and actor != target:
                raise ValueError("Resolver does not match the assigned actor")
            if entry["action"] in ("resolve", "dismiss") and "note" not in entry:
                raise ValueError("A closing action requires a note")
        if state != self.status:
            raise ValueError("History does not match alert status")
        if target != assignment:
            raise ValueError("Missing assignment history")
        return self


router = APIRouter(
    prefix="/families/{family_id}/alerts",
    tags=["Alerts"],
    dependencies=[Depends(_private_response)],
    responses={
        status: {"model": ErrorResponse}
        for status in (400, 401, 403, 404, 422, 429, 500, 503)
    },
)


@router.get("", operation_id="listAlerts", response_model=AlertSummaryPage)
def list_alerts(
    family_id: ResourceId, actor: Actor, service: Service, page: Pagination,
    profile_id: ResourceId | None = None, status: AlertStatus | None = None,
    start_at: Instant | None = None, end_at: Instant | None = None,
):
    return service.list_alerts(
        actor, family_id, page, profile_id=profile_id, status=status,
        start_at=start_at, end_at=end_at,
    )


@router.get("/{alert_id}", operation_id="getAlert", response_model=AlertDetail)
def get_alert(family_id: ResourceId, alert_id: ResourceId, actor: Actor, service: Service):
    return service.get_alert(actor, family_id, alert_id)


@router.post(
    "/{alert_id}/actions", operation_id="applyAlertAction", response_model=AlertDetail,
    responses={409: {"model": ErrorResponse}},
)
def apply_alert_action(
    family_id: ResourceId, alert_id: ResourceId, actor: Actor, service: Service,
    body: AlertAction, revision: Revision,
):
    return service.apply_alert_action(actor, family_id, alert_id, body.root, revision=revision)
