"""Profile-scoped routine routes mounted under the shared /api/v1 prefix."""

from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import AfterValidator, Field, with_config
from typing_extensions import TypedDict

from ..schemas import ErrorResponse, NonBlank, Page, ResourceId, Subject, Timezone
from ..services.care import Routine, RoutineCreate
from .families import Actor, Pagination, Revision, Service, _nonempty, _private_response


class RoutinePage(Page[Routine]):
    """Authorized routines for one profile."""


@with_config(extra="forbid", strict=True, json_schema_extra={"minProperties": 1})
class RoutineUpdate(TypedDict, total=False):
    """Omit unchanged fields. An explicit null clears the assignee."""

    routine_type: NonBlank
    title: NonBlank
    local_time: Annotated[str, Field(pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")]
    weekdays: Annotated[
        list[Annotated[int, Field(ge=1, le=7)]],
        Field(min_length=1, max_length=7, json_schema_extra={"uniqueItems": True}),
        AfterValidator(RoutineCreate.unique_days),
    ]
    timezone: Timezone
    grace_minutes: Annotated[int, Field(ge=0)]
    assigned_user_id: Subject | None


router = APIRouter(
    prefix="/families/{family_id}/profiles/{profile_id}/routines",
    tags=["Routines"],
    dependencies=[Depends(_private_response)],
    responses={
        status: {"model": ErrorResponse}
        for status in (400, 401, 403, 404, 422, 429, 500, 503)
    },
)
_WRITE = {409: {"model": ErrorResponse}}


@router.get("", operation_id="listRoutines", response_model=RoutinePage)
def list_routines(
    family_id: ResourceId, profile_id: ResourceId, actor: Actor, service: Service,
    page: Pagination,
):
    return service.list_routines(actor, family_id, profile_id, page)


@router.post(
    "", operation_id="createRoutine", status_code=201, response_model=Routine,
    responses=_WRITE,
)
def create_routine(
    family_id: ResourceId, profile_id: ResourceId, actor: Actor, service: Service,
    body: RoutineCreate, revision: Revision,
):
    return service.create_routine(
        actor, family_id, profile_id, body.model_dump(), revision=revision,
    )


@router.patch(
    "/{routine_id}", operation_id="updateRoutine", response_model=Routine, responses=_WRITE,
)
def update_routine(
    family_id: ResourceId, profile_id: ResourceId, routine_id: ResourceId,
    actor: Actor, service: Service, body: Annotated[RoutineUpdate, AfterValidator(_nonempty)],
    revision: Revision,
):
    return service.update_routine(
        actor, family_id, profile_id, routine_id, body, revision=revision,
    )


@router.delete(
    "/{routine_id}", operation_id="deactivateRoutine", status_code=204, responses=_WRITE,
)
def deactivate_routine(
    family_id: ResourceId, profile_id: ResourceId, routine_id: ResourceId,
    actor: Actor, service: Service, revision: Revision,
) -> None:
    service.deactivate_routine(actor, family_id, profile_id, routine_id, revision=revision)
