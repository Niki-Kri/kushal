"""Family and membership routes. Mount under the shared /api/v1 prefix."""

from typing import Annotated

from fastapi import APIRouter, Body, Depends, Header, Query, Request, Response
from pydantic import AfterValidator, Field, with_config
from typing_extensions import NotRequired, TypedDict

from ..core.exceptions import APIError, ErrorCode
from ..core.security import Principal, current_principal
from ..repositories.base import Query as PageQuery
from ..schemas import (
    APIModel, Cursor, ErrorResponse, Family, FamilyPage, Instant, Membership,
    NonBlank, Permissions, ProfileGrants, ResourceId, Role, Subject, Timezone,
)
from ..services.care import CareService
from .me import get_care_service


class FamilyCreate(APIModel):
    name: NonBlank
    timezone: Timezone


# PATCH fields may be omitted but never supplied as null. CareService also
# rejects empty patches and checks authority within the write transaction.
@with_config(extra="forbid", strict=True, json_schema_extra={"minProperties": 1})
class FamilyUpdate(TypedDict, total=False):
    name: NonBlank
    timezone: Timezone


class MembershipCreate(APIModel):
    user_id: Subject
    role: Role
    profile_grants: ProfileGrants


@with_config(extra="forbid", strict=True, json_schema_extra={"minProperties": 1})
class MembershipUpdate(TypedDict, total=False):
    role: Role
    profile_grants: ProfileGrants


@with_config(extra="forbid", strict=True)
class RestorationApplicationRequest(TypedDict):
    authorization_id: ResourceId


@with_config(extra="forbid", strict=True)
class RestorationApplicationPatch(TypedDict):
    apply_restoration: RestorationApplicationRequest


def _nonempty[T](patch: T) -> T:
    if not patch:
        raise ValueError("At least one change is required")
    return patch


def _exclusive_patch(schema: dict) -> None:
    # Both alternatives forbid extra keys, so mixed edits are rejected.
    schema["oneOf"] = schema.pop("anyOf")


MembershipPatch = Annotated[
    MembershipUpdate | RestorationApplicationPatch,
    AfterValidator(_nonempty),
    Body(json_schema_extra=_exclusive_patch),
]


class PendingRestoration(APIModel):
    authorization_id: ResourceId
    family_id: ResourceId
    profile_id: ResourceId
    user_id: Subject
    permissions: Annotated[Permissions, Field(min_length=1, max_length=19)]
    issued_at: Instant
    expires_at: Instant


@with_config(extra="forbid", strict=True)
class MembershipPage(TypedDict):
    items: list[Membership]
    next_cursor: Cursor | None
    pending_restorations: NotRequired[list[PendingRestoration]]


def _private_response(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


def _pagination(
    cursor: Cursor | None = None, limit: Annotated[int, Query(ge=1, le=100)] = 20
) -> PageQuery:
    return PageQuery(cursor=cursor, limit=limit)


def _demo_revision(
    request: Request,
    revision: Annotated[int | None, Header(alias="X-Demo-Revision", ge=1)] = None,
) -> int | None:
    # CareService determines whether this family requires a revision.
    values = request.headers.getlist("X-Demo-Revision")
    if values and (len(values) != 1 or not values[0].isascii() or not values[0].isdigit()):
        raise APIError(ErrorCode.VALIDATION_ERROR)
    return revision


Actor = Annotated[Principal, Depends(current_principal)]
Service = Annotated[CareService, Depends(get_care_service)]
Pagination = Annotated[PageQuery, Depends(_pagination)]
Revision = Annotated[int | None, Depends(_demo_revision)]

router = APIRouter(
    prefix="/families",
    dependencies=[Depends(_private_response)],
    responses={status: {"model": ErrorResponse} for status in (400, 401, 403, 422, 429, 500, 503)},
)
_READ = {404: {"model": ErrorResponse}}
_WRITE = {**_READ, 409: {"model": ErrorResponse}}


@router.get("", tags=["Families"], operation_id="listFamilies", response_model=FamilyPage)
def list_families(actor: Actor, service: Service, page: Pagination):
    return service.list_families(actor, page)


@router.post(
    "", tags=["Families"], operation_id="createFamily", status_code=201, responses=_WRITE
)
def create_family(actor: Actor, service: Service, body: FamilyCreate) -> Family:
    return service.create_family(actor, body.model_dump())


@router.get("/{family_id}", tags=["Families"], operation_id="getFamily", responses=_READ)
def get_family(family_id: ResourceId, actor: Actor, service: Service) -> Family:
    return service.get_family(actor, family_id)


@router.patch("/{family_id}", tags=["Families"], operation_id="updateFamily", responses=_WRITE)
def update_family(
    family_id: ResourceId, actor: Actor, service: Service,
    body: Annotated[FamilyUpdate, AfterValidator(_nonempty)], revision: Revision,
) -> Family:
    return service.update_family(actor, family_id, body, revision=revision)


@router.get(
    "/{family_id}/memberships", tags=["Memberships"], operation_id="listMemberships",
    response_model=MembershipPage, responses=_READ,
)
def list_memberships(family_id: ResourceId, actor: Actor, service: Service, page: Pagination):
    return service.list_memberships(actor, family_id, page)


@router.post(
    "/{family_id}/memberships", tags=["Memberships"], operation_id="createMembership",
    status_code=201, responses=_WRITE,
)
def create_membership(
    family_id: ResourceId, actor: Actor, service: Service, body: MembershipCreate,
    revision: Revision,
) -> Membership:
    return service.create_membership(actor, family_id, body.model_dump(), revision=revision)


@router.patch(
    "/{family_id}/memberships/{user_id}", tags=["Memberships"],
    operation_id="updateMembership", responses=_WRITE,
)
def update_membership(
    family_id: ResourceId, user_id: Subject, actor: Actor, service: Service,
    body: MembershipPatch, revision: Revision,
) -> Membership:
    if "profile_grants" in body:
        body = {**body, "profile_grants": [grant.model_dump() for grant in body["profile_grants"]]}
    return service.update_membership(actor, family_id, user_id, body, revision=revision)


@router.delete(
    "/{family_id}/memberships/{user_id}", tags=["Memberships"],
    operation_id="revokeMembership", status_code=204, responses=_WRITE,
)
def revoke_membership(
    family_id: ResourceId, user_id: Subject, actor: Actor, service: Service, revision: Revision
) -> None:
    service.revoke_membership(actor, family_id, user_id, revision=revision)
