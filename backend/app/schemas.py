"""Shared API v1 wire types. Authorization and ownership checks belong in services."""

import re
from datetime import datetime
from functools import cache
from typing import Annotated, Literal
from zoneinfo import available_timezones

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

from .core.exceptions import ErrorCode as ApplicationError


class APIModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)


# Preserve opaque values exactly, including case. Subjects need not be UUIDs.
NonBlank = Annotated[str, StringConstraints(strict=True, min_length=1, pattern=r"\S")]
type Subject = NonBlank
type Cursor = NonBlank
type ResourceId = Annotated[
    str,
    StringConstraints(
        strict=True,
        pattern=r"^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$",
    ),
    Field(json_schema_extra={"format": "uuid"}),
]


def _validate_instant(value: str) -> str:
    timestamp = r"\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z"
    if not re.fullmatch(timestamp, value, re.ASCII):
        raise ValueError("Expected an RFC3339 UTC timestamp ending in Z")
    datetime.fromisoformat(value)  # Reject impossible calendar dates and times.
    return value


@cache
def _timezone_names() -> frozenset[str]:
    return frozenset(available_timezones())


def _validate_timezone(value: str) -> str:
    if value not in _timezone_names():
        raise ValueError("Expected an IANA timezone name")
    return value


type Instant = Annotated[
    str,
    StringConstraints(strict=True, pattern="Z$"),
    AfterValidator(_validate_instant),
    Field(json_schema_extra={"format": "date-time"}),
]
type Timezone = Annotated[NonBlank, AfterValidator(_validate_timezone)]
type Role = Literal["admin", "parent", "self", "caregiver", "remote_member"]
type ProfileType = Literal["baby", "elderly"]
type Consent = Literal["pending", "granted", "revoked"]
type Permission = Literal[
    "profile.read", "profile.update", "routine.read", "routine.manage",
    "task.read", "task.complete", "task.skip", "observation.read",
    "observation.create", "environment.read", "environment.create",
    "insight.read", "timeline.read", "alert.read", "alert.acknowledge",
    "alert.assign", "alert.resolve", "alert.dismiss", "assistant.use",
]
type TaskStatus = Literal["pending", "completed", "unconfirmed", "skipped"]
type ObservationType = Literal[
    "activity_steps", "check_in", "feeding_ml", "feeding_event",
    "sleep_minutes", "diaper_change", "caregiver_note",
]
type InsightMetric = Literal["activity_steps", "sleep_minutes"]
type TimelineEventType = Literal[
    "observation_recorded", "environment_recorded", "task_unconfirmed",
    "task_completed", "task_skipped", "alert_created", "alert_acknowledged",
    "alert_assigned", "alert_resolved", "alert_dismissed",
]
type AlertStatus = Literal["new", "acknowledged", "assigned", "resolved", "dismissed"]
type Scenario = Literal[
    "normal_routine", "unconfirmed_check_in", "winter_routine_deviation",
    "infant_care_routine",
]


def _unique_permissions(values: list[Permission]) -> list[Permission]:
    if len(values) != len(set(values)):
        raise ValueError("Duplicate permissions")
    return values


Permissions = Annotated[
    list[Permission],
    AfterValidator(_unique_permissions),
    Field(json_schema_extra={"uniqueItems": True}),
]


class User(APIModel):
    user_id: Subject
    display_name: NonBlank
    preferred_language: NonBlank
    created_at: Instant


class Family(APIModel):
    family_id: ResourceId
    name: NonBlank
    timezone: Timezone
    owner_user_id: Subject


class ProfileGrant(APIModel):
    profile_id: ResourceId
    permissions: Permissions


class SharingLimit(APIModel):
    user_id: Subject
    permissions: Permissions


def _unique_profiles(grants: list[ProfileGrant]) -> list[ProfileGrant]:
    if len(grants) != len({grant.profile_id.lower() for grant in grants}):
        raise ValueError("Duplicate profile grants")
    return grants


ProfileGrants = Annotated[list[ProfileGrant], AfterValidator(_unique_profiles)]


class Membership(APIModel):
    family_id: ResourceId
    user_id: Subject
    role: Role
    profile_grants: ProfileGrants
    active: bool
    joined_at: Instant


class DemoSummary(APIModel):
    session_id: ResourceId
    family_id: ResourceId
    owner_user_id: Subject
    expires_at: Instant
    revision: int = Field(ge=1)
    can_simulate: bool = Field(json_schema_extra={"readOnly": True})
    can_reset: bool = Field(json_schema_extra={"readOnly": True})


class Me(APIModel):
    user: User
    memberships: list[Membership]
    active_demo: DemoSummary | None


class EvidenceReference(APIModel):
    type: Literal["task", "observation", "environment", "alert", "routine"]
    id: ResourceId


class Page[Item](APIModel):
    items: list[Item]
    next_cursor: Cursor | None


class FamilyPage(Page[Family]):
    pass


# Reuse B02's code names. Its internal (status, message) tuples are never sent.
def _validate_error_code(value: str) -> str:
    if value not in ApplicationError.__members__:
        raise ValueError("Unknown application error code")
    return value


type ErrorCode = Annotated[
    NonBlank,
    AfterValidator(_validate_error_code),
    Field(json_schema_extra={"enum": [code.name for code in ApplicationError]}),
]


class ErrorDetail(APIModel):
    field: NonBlank
    message: NonBlank


class ErrorBody(APIModel):
    code: ErrorCode
    message: NonBlank
    request_id: NonBlank
    details: list[ErrorDetail]


class ErrorResponse(APIModel):
    error: ErrorBody
