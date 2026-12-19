"""WinterShield reading validation and read-only outdoor weather selection.

The caller resolves membership and the active demo revision in its transaction.
Only the manual path accepts a client payload. Provider adapters for a fictional
location and the demo simulator supply measurements through separate trusted paths.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import uuid4

from pydantic import Field, FiniteFloat, TypeAdapter, ValidationError, with_config
from typing_extensions import NotRequired, TypedDict

from ..core.exceptions import APIError, ErrorCode
from ..core.permissions import ProfileAccess
from ..repositories.base import Document, FamilyScope, Record
from ..schemas import Instant, ResourceId


type LocationScope = Literal["indoor", "outdoor"]
type Freshness = Literal["available", "stale"]


@with_config(extra="forbid", strict=True, hide_input_in_errors=True)
class Measurements(TypedDict):
    temp_c: FiniteFloat
    humidity_pct: NotRequired[Annotated[FiniteFloat, Field(ge=0, le=100)]]
    observed_at: Instant


class EnvironmentCreate(Measurements):
    location_scope: Literal["indoor"]
    source: Literal["manual"]


class _StoredReading(Measurements):
    family_id: ResourceId
    profile_id: ResourceId
    reading_id: ResourceId
    location_scope: LocationScope
    source: Literal["manual", "provider", "simulated"]


class EnvironmentReading(_StoredReading):
    freshness: Freshness


_MEASUREMENTS = TypeAdapter(Measurements)
_MANUAL = TypeAdapter(EnvironmentCreate)
_STORED = TypeAdapter(_StoredReading)


def _freshness(observed_at: Instant, now: datetime, fresh_for: timedelta) -> Freshness | None:
    """Future measurements are unusable, regardless of their source."""
    if now.utcoffset() is None:
        raise ValueError("The evaluation clock must be timezone-aware")
    now = now.astimezone(UTC)
    observed = datetime.fromisoformat(observed_at)
    # Instant permits finer precision than datetime. At the cutoff, a nonzero
    # fractional remainder would otherwise admit a future measurement.
    fraction = observed_at[:-1].partition(".")[2]
    if observed > now or (observed == now and fraction[6:].strip("0")):
        return None
    return "available" if now - observed <= fresh_for else "stale"


@dataclass(frozen=True, slots=True)
class WeatherService:
    """Recompute freshness at each read, including for historical readings."""

    fresh_for: timedelta = timedelta(hours=1)

    def __post_init__(self) -> None:
        if not isinstance(self.fresh_for, timedelta) or self.fresh_for <= timedelta(0):
            raise ValueError("The freshness interval must be positive")

    def _build(
        self, scope: FamilyScope, profile_id: ResourceId, fields: Document, now: datetime,
    ) -> EnvironmentReading:
        data = _STORED.validate_python({
            **fields, "family_id": scope.family_id, "profile_id": profile_id,
            "reading_id": str(uuid4()),
        })
        freshness = _freshness(data["observed_at"], now, self.fresh_for)
        if freshness is None:
            raise APIError(ErrorCode.VALIDATION_ERROR)
        return {**data, "freshness": freshness}

    def manual_reading(
        self, scope: FamilyScope, access: ProfileAccess, body: Document, *, now: datetime,
    ) -> EnvironmentReading:
        access.require_resource(scope.family_id, access.profile_id)
        access.require("environment.create")
        access.require("environment.read")
        fields = _MANUAL.validate_python(body)
        return self._build(scope, access.profile_id, fields, now)

    def provider_reading(
        self, scope: FamilyScope, profile_id: ResourceId, measurements: Document, *, now: datetime,
    ) -> EnvironmentReading:
        """Normalize trusted outdoor data before storage. Never call from a client route."""
        fields = _MEASUREMENTS.validate_python(measurements)
        return self._build(scope, profile_id, {
            **fields, "source": "provider", "location_scope": "outdoor",
        }, now)

    def simulated_reading(
        self, scope: FamilyScope, profile_id: ResourceId, location_scope: LocationScope,
        measurements: Document, *, now: datetime,
    ) -> EnvironmentReading:
        """For the authorized simulator inside the current demo transaction only."""
        if scope.demo is None:
            raise APIError(ErrorCode.PERMISSION_DENIED)
        fields = _MEASUREMENTS.validate_python(measurements)
        return self._build(scope, profile_id, {
            **fields, "source": "simulated", "location_scope": location_scope,
        }, now)

    def reading_view(
        self, scope: FamilyScope, access: ProfileAccess, row: Record, *, now: datetime,
    ) -> EnvironmentReading | None:
        """Omit unsafe records before pagination, timeline projection or weather selection."""
        access.require_resource(scope.family_id, access.profile_id)
        access.require("environment.read")
        key = row.key
        if key.kind != "environment" or key.scope != scope or key.profile_id != access.profile_id:
            return None
        # Only expose public fields. Stored freshness and audit metadata are not inputs.
        try:
            data = _STORED.validate_python(row.data, extra="ignore")
        except ValidationError:
            return None
        if (data["family_id"] != scope.family_id or data["profile_id"] != access.profile_id
                or data["reading_id"] != key.record_id):
            return None
        source, location = data["source"], data["location_scope"]
        if ((source == "manual" and location != "indoor")
                or (source == "provider" and location != "outdoor")
                or (source == "simulated" and scope.demo is None)):
            return None
        freshness = _freshness(data["observed_at"], now, self.fresh_for)
        if freshness is None:
            return None
        return {**data, "freshness": freshness}

    def get_weather(
        self, scope: FamilyScope, access: ProfileAccess, rows: Iterable[Record], *, now: datetime,
    ) -> Document:
        """Consume repository history ordered by observed_at and reading_id descending."""
        access.require_resource(scope.family_id, access.profile_id)
        access.require("environment.read")
        for row in rows:
            reading = self.reading_view(scope, access, row, now=now)
            if reading is not None and reading["location_scope"] == "outdoor":
                return {
                    "availability": reading["freshness"],
                    "location_scope": "outdoor", "reading": reading,
                }
        return {"availability": "unavailable", "location_scope": "outdoor", "reading": None}
