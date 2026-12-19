"""Family task lists and versioned actions under the shared /api/v1 prefix."""

from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Query
from pydantic import BeforeValidator, Field, with_config
from typing_extensions import NotRequired, TypedDict

from ..schemas import (
    APIModel, ErrorResponse, Instant, NonBlank, Page, ResourceId, Subject, TaskStatus,
)
from .families import Actor, Pagination, Revision, Service, _private_response


class TaskComplete(APIModel):
    expected_version: int = Field(ge=1)


class TaskSkip(TaskComplete):
    note: NonBlank


class RoutineSummary(APIModel):
    title: NonBlank
    routine_type: NonBlank


@with_config(extra="forbid", strict=True)
class TaskActionHistoryEntry(TypedDict):
    action: Literal["complete", "skip", "unconfirmed"]
    actor_id: Subject | None
    actor_redacted: bool
    performed_at: Instant
    resulting_status: TaskStatus
    note: NotRequired[NonBlank]


class TaskOccurrence(APIModel):
    family_id: ResourceId
    profile_id: ResourceId
    task_id: ResourceId
    routine_id: ResourceId
    due_at: Instant
    status: TaskStatus
    completed_at: Instant | None
    completed_by: Subject | None
    version: int = Field(ge=1)
    history: list[TaskActionHistoryEntry]
    routine_summary: RoutineSummary
    assigned_user_id: Subject | None
    assignee_redacted: bool
    can_complete: bool
    can_skip: bool
    completion_actor_redacted: bool


class TaskOccurrencePage(Page[TaskOccurrence]):
    """Authorized occurrences for the requested profile-local calendar day."""


def _calendar_day(value: str) -> date:
    # Reject timestamps, compact dates and ISO week dates accepted by date parsers.
    day = date.fromisoformat(value)
    if day.isoformat() != value:
        raise ValueError("Expected YYYY-MM-DD")
    return day


router = APIRouter(
    prefix="/families/{family_id}/tasks",
    tags=["Tasks"],
    dependencies=[Depends(_private_response)],
    responses={
        status: {"model": ErrorResponse}
        for status in (400, 401, 403, 404, 422, 429, 500, 503)
    },
)
_WRITE = {409: {"model": ErrorResponse}}


@router.get("", operation_id="listTasks", response_model=TaskOccurrencePage)
def list_tasks(
    family_id: ResourceId, actor: Actor, service: Service, page: Pagination,
    day: Annotated[date, BeforeValidator(_calendar_day), Query(alias="date")],
    profile_id: ResourceId | None = None,
):
    return service.list_tasks(actor, family_id, day, page, profile_id=profile_id)


@router.post(
    "/{task_id}/complete", operation_id="completeTask", response_model=TaskOccurrence,
    responses=_WRITE,
)
def complete_task(
    family_id: ResourceId, task_id: ResourceId, actor: Actor, service: Service,
    body: TaskComplete, revision: Revision,
    idempotency_key: Annotated[NonBlank, Header(alias="Idempotency-Key")],
):
    return service.complete_task(
        actor, family_id, task_id, body.model_dump(),
        idempotency_key=idempotency_key, revision=revision,
    )


@router.post(
    "/{task_id}/skip", operation_id="skipTask", response_model=TaskOccurrence,
    responses=_WRITE,
)
def skip_task(
    family_id: ResourceId, task_id: ResourceId, actor: Actor, service: Service,
    body: TaskSkip, revision: Revision,
):
    return service.skip_task(actor, family_id, task_id, body.model_dump(), revision=revision)
