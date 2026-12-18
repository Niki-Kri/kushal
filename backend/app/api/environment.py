"""Authenticated WinterShield readings and outdoor weather under /api/v1."""

from typing import Annotated, Literal, Self

from fastapi import APIRouter, Depends
from pydantic import Field, RootModel, model_validator

from ..schemas import APIModel, ErrorResponse, Instant, Page, ResourceId
from ..services.weather import EnvironmentCreate, EnvironmentReading, LocationScope
from .families import Actor, Pagination, Revision, Service, _private_response


class EnvironmentReadingPage(Page[EnvironmentReading]):
    """Authorized readings ordered by observation time, newest first."""


class _Unavailable(APIModel):
    availability: Literal["unavailable"]
    location_scope: Literal["outdoor"]
    reading: None


class _OutdoorWeather(APIModel):
    location_scope: Literal["outdoor"]
    reading: EnvironmentReading
    availability: Literal["available", "stale"]

    @model_validator(mode="after")
    def validate_reading(self) -> Self:
        if self.reading["location_scope"] != "outdoor" or self.reading["source"] == "manual":
            raise ValueError("Weather requires an outdoor provider or simulated reading")
        if self.reading["freshness"] != self.availability:
            raise ValueError("Weather availability must match reading freshness")
        return self


class WeatherResult(RootModel[Annotated[
    _Unavailable | _OutdoorWeather, Field(discriminator="availability"),
]]):
    """Unavailable weather has a null reading and still returns HTTP 200."""


router = APIRouter(
    prefix="/families/{family_id}/profiles/{profile_id}",
    tags=["Environment"],
    dependencies=[Depends(_private_response)],
    responses={
        status: {"model": ErrorResponse}
        for status in (400, 401, 403, 404, 422, 429, 500, 503)
    },
)


@router.get("/environment", operation_id="listReadings", response_model=EnvironmentReadingPage)
def list_readings(
    family_id: ResourceId, profile_id: ResourceId, actor: Actor, service: Service,
    page: Pagination, location_scope: LocationScope | None = None,
    start_at: Instant | None = None, end_at: Instant | None = None,
):
    return service.list_readings(
        actor, family_id, profile_id, page, location_scope=location_scope,
        start_at=start_at, end_at=end_at,
    )


@router.post(
    "/environment", operation_id="createReading", status_code=201,
    response_model=EnvironmentReading, responses={409: {"model": ErrorResponse}},
)
def create_reading(
    family_id: ResourceId, profile_id: ResourceId, actor: Actor, service: Service,
    body: EnvironmentCreate, revision: Revision,
):
    return service.create_reading(actor, family_id, profile_id, body, revision=revision)


@router.get("/weather", operation_id="getWeather", response_model=WeatherResult)
def get_weather(family_id: ResourceId, profile_id: ResourceId, actor: Actor, service: Service):
    return service.get_weather(actor, family_id, profile_id)
