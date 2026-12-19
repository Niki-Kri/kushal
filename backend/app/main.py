"""Kushal ASGI application and public readiness endpoint."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Literal

from fastapi import APIRouter, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from mangum import Mangum
from pydantic import BaseModel, ConfigDict

from .api import (
    alerts, assistant, demo, environment, families, insights, me, observations, profiles, routines, tasks,
)
from .config import Settings, get_settings
from .core.exceptions import APIError, ErrorCode, register_exception_handlers
from .repositories.sqlite import SQLiteRepository
from .schemas import ErrorResponse, User
from .services.care import Account, CareService


def _local_service(settings: Settings) -> CareService:
    """Provision only the two local identities from the /me contract examples."""
    if settings.app_env != "local" or settings.data_backend != "sqlite":
        raise ValueError("Local identities require local SQLite")
    return _provisioned_service(settings, SQLiteRepository(settings.sqlite_path),
                                ("fictional-rahul", "fictional-meera"))


def _provisioned_service(settings, repository, pair):
    accounts = {
        subject: Account(
            user=User(
                user_id=subject,
                display_name=name,
                preferred_language="en",
                created_at="2026-12-18T12:00:00Z",
            ),
            can_simulate=settings.demo_enabled,
            can_reset=settings.demo_enabled and subject == pair[0],
        )
        for subject, name in zip(pair, ("Rahul", "Meera")) if subject
    }
    return CareService(repository, accounts.get, demo_enabled=settings.demo_enabled,
                       demo_pair=pair if settings.demo_enabled else None)


def build_service(settings: Settings) -> CareService:
    if settings.app_env == "local":
        return _local_service(settings)
    from .repositories.dynamodb import DynamoDBRepository

    pair = (settings.demo_owner_sub, settings.demo_caregiver_sub) if settings.demo_enabled else ()
    return _provisioned_service(settings, DynamoDBRepository(settings.dynamodb_table), pair)


class Health(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["ready"]


api = APIRouter(prefix="/api/v1")


@api.get(
    "/health",
    operation_id="getHealth",
    tags=["Account"],
    summary="Get health",
    openapi_extra={"security": []},
    responses={
        429: {"model": ErrorResponse, "description": "Rate limit exceeded"},
        500: {"model": ErrorResponse, "description": "Internal server error"},
        503: {"model": ErrorResponse, "description": "Service unavailable"},
    },
)
async def get_health(request: Request) -> Health:
    """Public minimal readiness only. No records or diagnostics."""
    if getattr(request.app.state, "care_service", None) is None:
        raise APIError(ErrorCode.SERVICE_UNAVAILABLE)
    return Health(status="ready")


api.include_router(me.router)
api.include_router(families.router)
api.include_router(profiles.router)
api.include_router(routines.router)
api.include_router(tasks.router)
api.include_router(observations.router)
api.include_router(environment.router)
api.include_router(alerts.router)
api.include_router(insights.router)
api.include_router(assistant.router)
api.include_router(demo.router)


def create_app() -> FastAPI:
    """Validate configuration before accepting requests."""
    settings = get_settings()
    local = settings.app_env == "local"

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        application.state.care_service = build_service(settings)
        try:
            yield
        finally:
            application.state.care_service = None

    application = FastAPI(
        title="Kushal shared API",
        version="1.0.0",
        debug=False,
        lifespan=lifespan,
        docs_url="/docs" if local else None,
        redoc_url=None,
        openapi_url="/openapi.json" if local else None,
        swagger_ui_oauth2_redirect_url=None,
    )
    application.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_methods=["GET", "POST", "PATCH", "DELETE"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "Idempotency-Key",
            "X-Demo-Revision",
        ],
    )
    register_exception_handlers(application)
    application.include_router(api)
    return application


app = create_app()


@lru_cache(maxsize=1)
def _adapter():
    settings = get_settings()
    if settings.app_env != "aws":
        raise RuntimeError("The API Lambda requires AWS configuration")
    app.state.care_service = build_service(settings)
    return Mangum(app, lifespan="off")


def lambda_handler(event, context):
    return _adapter()(event, context)
