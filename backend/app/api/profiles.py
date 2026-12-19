"""Profile and consent routes mounted under the shared /api/v1 prefix."""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends
from pydantic import AfterValidator, BeforeValidator, ConfigDict, Field, RootModel, with_config
from typing_extensions import NotRequired, TypedDict

from ..schemas import (
    APIModel, Consent, ErrorResponse, NonBlank, Page, Permissions,
    ProfileType, ResourceId, SharingLimit, Subject, Timezone,
)
from .families import (
    Actor, Pagination, PendingRestoration, Revision, Service,
    _exclusive_patch, _nonempty, _private_response,
)


@with_config(extra="forbid", strict=True)
class ProfileCreate(TypedDict):
    display_name: NonBlank
    profile_type: ProfileType
    timezone: Timezone
    contact: NotRequired[NonBlank]


@with_config(extra="forbid", strict=True, json_schema_extra={"minProperties": 1})
class ProfileUpdate(TypedDict, total=False):
    display_name: NonBlank
    timezone: Timezone
    contact: NonBlank | None


@with_config(extra="forbid", strict=True, json_schema_extra={"minProperties": 1})
class ConsentUpdate(TypedDict, total=False):
    consent_status: Consent
    sharing_limits: list[SharingLimit]


class _Approve(APIModel):
    user_id: Subject
    permissions: Annotated[Permissions, Field(min_length=1, max_length=19)]


def _require_true(value: object) -> Literal[True]:
    # JSON number 1 must not be accepted as an affirmative withdrawal.
    if value is not True:
        raise ValueError("Withdrawal requires true")
    return True


class _Withdraw(APIModel):
    authorization_id: ResourceId
    withdraw: Annotated[Literal[True], BeforeValidator(_require_true)]


class RestorationAuthorizationRequest(RootModel[_Approve | _Withdraw]):
    model_config = ConfigDict(json_schema_extra=_exclusive_patch)


class RestorationAuthorizationPatch(APIModel):
    restoration_authorization: RestorationAuthorizationRequest


class ProfilePatch(RootModel[Annotated[
    ProfileUpdate | ConsentUpdate | RestorationAuthorizationPatch,
    AfterValidator(_nonempty),
]]):
    """Exactly one of metadata, consent, or restoration. Preserve omitted fields."""

    model_config = ConfigDict(json_schema_extra=_exclusive_patch)


@with_config(extra="forbid", strict=True)
class _ProfileSummary(ProfileCreate):
    family_id: ResourceId
    profile_id: ResourceId
    consent_status: Consent
    linked_user_id: Subject | None
    permitted_context: Permissions


class CareProfilePage(Page[_ProfileSummary]):
    """List items cannot contain private sharing or restoration metadata."""


@with_config(extra="forbid", strict=True)
class CareProfile(_ProfileSummary):
    sharing_limits: NotRequired[list[SharingLimit]]
    pending_restorations: NotRequired[list[PendingRestoration]]


@with_config(extra="forbid", strict=True)
class ConsentView(TypedDict):
    """Management-only view when ordinary care access is unavailable."""

    profile_id: ResourceId
    consent_status: Consent
    sharing_limits: list[SharingLimit]
    pending_restorations: NotRequired[list[PendingRestoration]]


ProfileDetail = Annotated[CareProfile | ConsentView, Field(json_schema_extra=_exclusive_patch)]

router = APIRouter(
    prefix="/families/{family_id}/profiles",
    tags=["Profiles"],
    dependencies=[Depends(_private_response)],
    responses={
        status: {"model": ErrorResponse}
        for status in (400, 401, 403, 404, 422, 429, 500, 503)
    },
)
_WRITE = {409: {"model": ErrorResponse}}


@router.get("", operation_id="listProfiles", response_model=CareProfilePage)
def list_profiles(family_id: ResourceId, actor: Actor, service: Service, page: Pagination):
    return service.list_profiles(actor, family_id, page)


@router.post(
    "", operation_id="createProfile", status_code=201, response_model=_ProfileSummary,
    responses=_WRITE,
)
def create_profile(
    family_id: ResourceId, actor: Actor, service: Service, body: ProfileCreate,
    revision: Revision,
):
    return service.create_profile(actor, family_id, body, revision=revision)


@router.get("/{profile_id}", operation_id="getProfile", response_model=ProfileDetail)
def get_profile(family_id: ResourceId, profile_id: ResourceId, actor: Actor, service: Service):
    return service.get_profile(actor, family_id, profile_id)


@router.patch("/{profile_id}", operation_id="updateProfile", status_code=204, responses=_WRITE)
def update_profile(
    family_id: ResourceId, profile_id: ResourceId, actor: Actor, service: Service,
    body: ProfilePatch, revision: Revision,
) -> None:
    service.update_profile(actor, family_id, profile_id, body.model_dump(), revision=revision)


@router.delete("/{profile_id}", operation_id="removeProfile", status_code=204, responses=_WRITE)
def remove_profile(
    family_id: ResourceId, profile_id: ResourceId, actor: Actor, service: Service,
    revision: Revision,
) -> None:
    service.remove_profile(actor, family_id, profile_id, revision=revision)
