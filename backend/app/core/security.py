"""Verify bearer access tokens. Family grants and consent require separate checks."""

import os
import re
from dataclasses import dataclass, field
from functools import lru_cache
from secrets import token_bytes
from time import time
from typing import Annotated

import jwt
from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer, SecurityScopes
from jwt.exceptions import PyJWKClientConnectionError, PyJWKSetError

from ..config import get_settings
from ..schemas import Subject
from .exceptions import APIError, ErrorCode


_BEARER = HTTPBearer(scheme_name="BearerAuth", bearerFormat="JWT", auto_error=False)
_LOCAL_SUBJECTS = frozenset({"fictional-rahul", "fictional-meera"})
_LOCAL_ISSUER = "urn:kushal:local"
_LOCAL_CLIENT = "kushal-local"
_LOCAL_SCOPE = "kushal.local"
_REQUIRED = ["iss", "sub", "client_id", "token_use", "iat", "exp", "scope"]
_COMPACT_JWT = re.compile(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")
# OAuth scope tokens are printable ASCII excluding double quotes and backslashes.
_SCOPE = re.compile(r'[\x21\x23-\x5b\x5d-\x7e]+')


@dataclass(frozen=True, slots=True)
class Principal:
    """Only verified identity data. Token roles are never application grants."""

    subject: Subject = field(repr=False)
    scopes: frozenset[str] = field(repr=False)
    expires_at: int


@lru_cache(maxsize=1)
def _local_key() -> bytes:
    # Keep the development secret out of files, client bundles and logs.
    return token_bytes(32)


def _require_local() -> None:
    if get_settings().app_env != "local" or "AWS_LAMBDA_FUNCTION_NAME" in os.environ:
        raise APIError(ErrorCode.AUTHENTICATION_REQUIRED)


def issue_local_token(subject: Subject) -> str:
    """For trusted in-process development fixtures only. Never expose as a route."""
    _require_local()
    if subject not in _LOCAL_SUBJECTS:
        raise APIError(ErrorCode.AUTHENTICATION_REQUIRED)
    now = int(time())
    return jwt.encode(
        {
            "iss": _LOCAL_ISSUER,
            "client_id": _LOCAL_CLIENT,
            "sub": subject,
            "token_use": "access",
            "scope": _LOCAL_SCOPE,
            "iat": now,
            "exp": now + 900,
        },
        _local_key(),
        algorithm="HS256",
    )


@lru_cache(maxsize=1)
def _jwks(issuer: str) -> jwt.PyJWKClient:
    # Only the validated server setting selects the endpoint, never JWT claims.
    return jwt.PyJWKClient(f"{issuer}/.well-known/jwks.json", timeout=3)


def _cognito_key(token: str, issuer: str) -> jwt.PyJWK:
    header = jwt.get_unverified_header(token)
    kid = header.get("kid")
    if header.get("alg") != "RS256" or not isinstance(kid, str) or not kid.strip():
        raise jwt.InvalidTokenError()
    try:
        key = _jwks(issuer).get_signing_key(kid)
    except (PyJWKClientConnectionError, PyJWKSetError, OSError, ValueError):
        raise APIError(ErrorCode.SERVICE_UNAVAILABLE) from None
    if key.key_type != "RSA" or key.algorithm_name != "RS256":
        raise jwt.InvalidTokenError()
    return key


def verify_access_token(token: str, *, required_scopes: tuple[str, ...] = ()) -> Principal:
    """Verify the configured issuer's access token before trusting any claims."""
    if not isinstance(token, str) or not _COMPACT_JWT.fullmatch(token):
        raise APIError(ErrorCode.AUTHENTICATION_REQUIRED)
    settings = get_settings()
    local = settings.app_env == "local"
    try:
        if local:
            _require_local()
            issuer, client = _LOCAL_ISSUER, _LOCAL_CLIENT
            key, algorithm = _local_key(), "HS256"
        else:
            issuer, client = settings.cognito_issuer, settings.cognito_client_id
            if not issuer or not client:
                raise APIError(ErrorCode.SERVICE_UNAVAILABLE)
            key, algorithm = _cognito_key(token, issuer), "RS256"

        # Cognito access tokens identify the app via client_id. Keep PyJWT's
        # audience check enabled: no resource-bound audience is configured yet.
        claims = jwt.decode(
            token, key, algorithms=[algorithm], issuer=issuer, options={"require": _REQUIRED}
        )
        subject, scope = claims["sub"], claims["scope"]
        if (
            claims["client_id"] != client
            or claims["token_use"] != "access"
            or not isinstance(subject, str)
            or not subject.strip()
            or not isinstance(scope, str)
            or any(type(claims[k]) is not int for k in ("iat", "exp", "nbf") if k in claims)
            or claims["exp"] <= claims["iat"]
        ):
            raise jwt.InvalidTokenError()
        scopes = frozenset(scope.split(" "))
        if not all(_SCOPE.fullmatch(item) for item in scopes):
            raise jwt.InvalidTokenError()
        if local and (subject not in _LOCAL_SUBJECTS or scopes != {_LOCAL_SCOPE}):
            raise jwt.InvalidTokenError()
    except (jwt.PyJWTError, TypeError, ValueError, OverflowError, RecursionError):
        raise APIError(ErrorCode.AUTHENTICATION_REQUIRED) from None

    if not scopes.issuperset(required_scopes):
        raise APIError(ErrorCode.PERMISSION_DENIED)
    return Principal(subject, scopes, claims["exp"])


def current_principal(
    request: Request,
    security_scopes: SecurityScopes,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_BEARER)],
) -> Principal:
    """FastAPI dependency for protected routes. Run blocking JWKS I/O off the event loop."""
    if credentials is None or len(request.headers.getlist("authorization")) != 1:
        raise APIError(ErrorCode.AUTHENTICATION_REQUIRED)
    return verify_access_token(
        credentials.credentials, required_scopes=tuple(security_scopes.scopes)
    )
