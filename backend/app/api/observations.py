"""Profile observations and the authorized family timeline under /api/v1."""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header
from pydantic import Field, RootModel

from ..schemas import (
    APIModel, ErrorResponse, Instant, NonBlank, ObservationType, Page, ResourceId,
    Subject, TimelineEventType,
)
from ..services.care import (
    ActivitySteps, CaregiverNote, FeedingMl, ObservationCreate as ManualObservation,
    RecordedEvent, SleepMinutes,
)
from .families import Actor, Pagination, Revision, Service, _private_response


class ObservationCreate(RootModel[ManualObservation]):
    """Only manual observations may be submitted by clients."""


class _SavedObservation(APIModel):
    family_id: ResourceId
    profile_id: ResourceId
    observation_id: ResourceId
    recorded_by: Subject
    created_at: Instant
    source: Literal["manual", "sensor", "simulated"]


# Keep the same per-type value and unit checks for all stored sources.
class _Steps(_SavedObservation, ActivitySteps):
    pass


class _Sleep(_SavedObservation, SleepMinutes):
    pass


class _Feeding(_SavedObservation, FeedingMl):
    pass


class _Event(_SavedObservation, RecordedEvent):
    pass


class _Note(_SavedObservation, CaregiverNote):
    pass


class Observation(RootModel[Annotated[
    _Steps | _Sleep | _Feeding | _Event | _Note,
    Field(discriminator="observation_type"),
]]):
    """Canonical record including server-derived identity and creation time."""


class ObservationPage(Page[Observation]):
    """Profile history ordered by occurrence time."""


class TimelineEvent(APIModel):
    family_id: ResourceId
    profile_id: ResourceId
    event_id: ResourceId
    actor_id: Subject | None
    event_type: TimelineEventType
    referenced_id: ResourceId
    created_at: Instant
    summary: NonBlank
    reference_type: Literal["observation", "environment", "task", "alert"]


class TimelineEventPage(Page[TimelineEvent]):
    """Family events filtered by current access to their references."""


router = APIRouter(
    prefix="/families/{family_id}",
    dependencies=[Depends(_private_response)],
    responses={
        status: {"model": ErrorResponse}
        for status in (400, 401, 403, 404, 422, 429, 500, 503)
    },
)
_OBSERVATIONS = "/profiles/{profile_id}/observations"


@router.get(
    _OBSERVATIONS, operation_id="listObservations", tags=["Observations"],
    response_model=ObservationPage,
)
def list_observations(
    family_id: ResourceId, profile_id: ResourceId, actor: Actor, service: Service,
    page: Pagination, observation_type: ObservationType | None = None,
    start_at: Instant | None = None, end_at: Instant | None = None,
):
    return service.list_observations(
        actor, family_id, profile_id, page, observation_type=observation_type,
        start_at=start_at, end_at=end_at,
    )


@router.post(
    _OBSERVATIONS, operation_id="createObservation", tags=["Observations"],
    status_code=201, response_model=Observation, responses={409: {"model": ErrorResponse}},
)
def create_observation(
    family_id: ResourceId, profile_id: ResourceId, actor: Actor, service: Service,
    body: ObservationCreate, revision: Revision,
    idempotency_key: Annotated[NonBlank, Header(alias="Idempotency-Key")],
):
    return service.create_observation(
        actor, family_id, profile_id, body.model_dump(),
        idempotency_key=idempotency_key, revision=revision,
    )


@router.get(
    "/timeline", operation_id="listTimeline", tags=["Timeline"],
    response_model=TimelineEventPage,
)
def list_timeline(
    family_id: ResourceId, actor: Actor, service: Service, page: Pagination,
    profile_id: ResourceId | None = None, start_at: Instant | None = None,
    end_at: Instant | None = None,
):
    return service.list_timeline(
        actor, family_id, page, profile_id=profile_id, start_at=start_at, end_at=end_at,
    )
