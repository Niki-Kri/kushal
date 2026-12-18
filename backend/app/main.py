"""Kushal ASGI application and public readiness endpoint."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import APIRouter, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict

from .api import environment, families, me, observations, profiles, routines, tasks
from .config import Settings, get_settings
from .core.exceptions import APIError, ErrorCode, register_exception_handlers
from .repositories.sqlite import SQLiteRepository
from .schemas import ErrorResponse, User
from .services.care import Account, CareService


def _local_service(settings: Settings) -> CareService:
    """Provision only the two local identities from the /me contract examples."""
    repository = SQLiteRepository(settings.sqlite_path)
    accounts = {
        subject: Account(
            user=User(
                user_id=subject,
                display_name=name,
                preferred_language="en",
                created_at="2026-12-18T12:00:00Z",
            ),
            can_simulate=settings.demo_enabled,
            can_reset=settings.demo_enabled and subject == "fictional-rahul",
        )
        for subject, name in (("fictional-rahul", "Rahul"), ("fictional-meera", "Meera"))
    }
    return CareService(repository, accounts.get, demo_enabled=settings.demo_enabled)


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


def create_app() -> FastAPI:
    """Validate configuration before accepting requests."""
    settings = get_settings()
    local = settings.app_env == "local"

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        # Initialize once at startup, never on import or per request. AWS stays
        # unavailable until its repository and account provider are configured.
        application.state.care_service = _local_service(settings) if local else None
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
