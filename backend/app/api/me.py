"""Authenticated account discovery. Mount below the shared /api/v1 prefix."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from ..core.exceptions import APIError, ErrorCode
from ..core.security import Principal, current_principal
from ..schemas import ErrorResponse, Me
from ..services.care import CareService


router = APIRouter(tags=["Account"])


def get_care_service(request: Request) -> CareService:
    """Use the application-owned service so requests share its repository."""
    service = getattr(request.app.state, "care_service", None)
    if service is None:
        raise APIError(ErrorCode.SERVICE_UNAVAILABLE)
    return service


@router.get(
    "/me",
    operation_id="getCurrentAccount",
    summary="Get current account",
    response_model=Me,
    responses={
        401: {"model": ErrorResponse, "description": "Authentication required"},
        403: {"model": ErrorResponse, "description": "Access denied"},
        429: {"model": ErrorResponse, "description": "Rate limit exceeded"},
        500: {"model": ErrorResponse, "description": "Internal server error"},
        503: {"model": ErrorResponse, "description": "Service unavailable"},
    },
)
def get_current_account(
    response: Response,
    principal: Annotated[Principal, Depends(current_principal)],
    service: Annotated[CareService, Depends(get_care_service)],
) -> Me:
    """Return the verified caller's memberships and current demo capabilities."""
    try:
        account = service.get_current_account(principal)
    except APIError as exc:
        # /me has no caller-selected resource. Conceal missing provisioning.
        if exc.code is ErrorCode.RESOURCE_NOT_FOUND:
            raise APIError(ErrorCode.PERMISSION_DENIED) from None
        if exc.code is ErrorCode.CONFLICT:
            raise APIError(ErrorCode.SERVICE_UNAVAILABLE) from None
        if exc.code is ErrorCode.VALIDATION_ERROR:
            raise APIError(ErrorCode.INTERNAL_ERROR) from None
        raise

    if account.user.user_id != principal.subject or any(
        not member.active or member.user_id != principal.subject
        for member in account.memberships
    ):
        raise APIError(ErrorCode.INTERNAL_ERROR)
    if account.active_demo and not any(
        member.family_id == account.active_demo.family_id for member in account.memberships
    ):
        raise APIError(ErrorCode.INTERNAL_ERROR)
    response.headers["Cache-Control"] = "no-store"
    return account
