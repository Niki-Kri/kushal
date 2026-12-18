"""Safe HTTP errors for the Kushal API v1 contract."""

from enum import Enum, unique
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse, Response


@unique
class ErrorCode(Enum):
    """Member names are the public codes in OpenAPI's ErrorCode schema."""

    BAD_REQUEST = 400, "The request is malformed."
    INVALID_CURSOR = 400, "Restart the query without the cursor."
    DEMO_REVISION_REQUIRED = 400, "The X-Demo-Revision header is required."
    IDEMPOTENCY_KEY_REQUIRED = 400, "The Idempotency-Key header is required."
    AUTHENTICATION_REQUIRED = 401, "Authentication is required."
    PERMISSION_DENIED = 403, "This action is not permitted."
    DEMO_EXPIRED = 403, "Your demo has expired."
    RESOURCE_NOT_FOUND = 404, "The requested resource was not found."
    STALE_VERSION = 409, "Refresh the record before acting."
    STALE_DEMO_REVISION = 409, "Refresh the demo before continuing."
    IDEMPOTENCY_CONFLICT = 409, "This key was used for a different request."
    IDEMPOTENCY_IN_PROGRESS = 409, "Retry shortly with the same input and key."
    INVALID_TRANSITION = 409, "The current state does not allow this action."
    TASK_SUPERSEDED = 409, "Refresh the task list before acting."
    CONFLICT = 409, "Refresh the current state before continuing."
    VALIDATION_ERROR = 422, "Check the request parameters and data."
    RATE_LIMITED = 429, "Too many requests. Please wait before trying again."
    INTERNAL_ERROR = 500, "An unexpected error occurred."
    SERVICE_UNAVAILABLE = 503, "The service is temporarily unavailable."

    def __init__(self, status: int, message: str) -> None:
        self.status = status
        self.message = message


class APIError(Exception):
    """Raise a specific contract error after checking its preconditions."""

    def __init__(self, code: ErrorCode) -> None:
        super().__init__(code.name)
        self.code = code


def _response(
    code: ErrorCode, details: list[dict[str, str]] | None = None
) -> JSONResponse:
    # Never echo client request IDs, exception text, or validation inputs.
    headers = {"Cache-Control": "no-store"}
    if code is ErrorCode.AUTHENTICATION_REQUIRED:
        headers["WWW-Authenticate"] = "Bearer"
    return JSONResponse(
        status_code=code.status,
        headers=headers,
        content={
            "error": {
                "code": code.name,
                "message": code.message,
                "request_id": str(uuid4()),
                "details": details or [],
            }
        },
    )


async def _application_error(request: Request, exc: APIError) -> JSONResponse:
    return _response(exc.code)


_MISSING_HEADERS = {
    "authorization": ErrorCode.AUTHENTICATION_REQUIRED,
    "idempotency-key": ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
    "x-demo-revision": ErrorCode.DEMO_REVISION_REQUIRED,
}


async def _validation_error(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    # Pydantic locations can contain arbitrary input keys. Expose only the
    # request section, once per section, even for large or nested payloads.
    sections: set[str] = set()
    missing_headers: set[str] = set()
    for error in exc.errors():
        location = error.get("loc", ())
        if error.get("type") == "json_invalid":
            return _response(ErrorCode.BAD_REQUEST)
        if not location:
            continue
        if location[0] in ("body", "path", "query", "header"):
            sections.add(location[0])
        if (
            location[0] == "header"
            and len(location) == 2
            and error.get("type") == "missing"
        ):
            missing_headers.add(str(location[1]).lower())

    for header, code in _MISSING_HEADERS.items():
        if header in missing_headers:
            return _response(code)
    return _response(
        ErrorCode.VALIDATION_ERROR,
        [
            {"field": section, "message": "Missing or invalid value."}
            for section in sorted(sections)
        ],
    )


_HTTP_DEFAULTS = {
    400: ErrorCode.BAD_REQUEST,
    401: ErrorCode.AUTHENTICATION_REQUIRED,
    403: ErrorCode.PERMISSION_DENIED,
    404: ErrorCode.RESOURCE_NOT_FOUND,
    409: ErrorCode.CONFLICT,
    422: ErrorCode.VALIDATION_ERROR,
    429: ErrorCode.RATE_LIMITED,
    500: ErrorCode.INTERNAL_ERROR,
    503: ErrorCode.SERVICE_UNAVAILABLE,
}


async def _http_error(request: Request, exc: HTTPException) -> Response:
    code = _HTTP_DEFAULTS.get(exc.status_code)
    if code is not None:
        return _response(code)
    # Preserve protocol errors outside the application contract (e.g. 405)
    # without inventing an application code or forwarding arbitrary details.
    headers = {}
    if exc.status_code == 405 and exc.headers and "Allow" in exc.headers:
        headers["Allow"] = exc.headers["Allow"]
    return Response(status_code=exc.status_code, headers=headers)


async def _unexpected_error(request: Request, exc: Exception) -> JSONResponse:
    return _response(ErrorCode.INTERNAL_ERROR)


def register_exception_handlers(app: FastAPI) -> None:
    """Install before serving requests. Keep debug mode off to hide tracebacks."""
    app.add_exception_handler(APIError, _application_error)
    app.add_exception_handler(RequestValidationError, _validation_error)
    app.add_exception_handler(HTTPException, _http_error)
    app.add_exception_handler(Exception, _unexpected_error)
