"""Kushal ASGI application and public readiness endpoint."""

from typing import Literal

from fastapi import APIRouter, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict

from .config import get_settings
from .core.exceptions import register_exception_handlers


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
        429: {"description": "Rate limit exceeded"},
        500: {"description": "Internal server error"},
        503: {"description": "Service unavailable"},
    },
)
async def get_health() -> Health:
    """Public minimal readiness only. No records or diagnostics."""
    return Health(status="ready")


def create_app() -> FastAPI:
    """Validate configuration before accepting requests."""
    settings = get_settings()
    local = settings.app_env == "local"
    application = FastAPI(
        title="Kushal shared API",
        version="1.0.0",
        debug=False,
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
