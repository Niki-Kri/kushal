"""Backend configuration. Loading settings never contacts AWS or opens a database."""

import os
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal, Self

from pydantic import (
    AnyHttpUrl,
    Field,
    SecretStr,
    StringConstraints,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[1]
NonBlank = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class Settings(BaseSettings):
    """Read the B01 environment variables, with process values taking precedence."""

    model_config = SettingsConfigDict(
        env_file_encoding="utf-8-sig",
        env_parse_none_str="",
        hide_input_in_errors=True,
        frozen=True,
    )

    app_env: Literal["local", "aws"] = "local"
    data_backend: Literal["sqlite", "dynamodb"] = "sqlite"
    sqlite_path: Path = Path("kushal.sqlite3")
    demo_enabled: bool = False
    allowed_origins: tuple[NonBlank, ...] = Field(
        default=("http://localhost:5173",), min_length=1
    )

    dynamodb_table: NonBlank | None = None
    cognito_issuer: NonBlank | None = None
    cognito_client_id: NonBlank | None = None
    demo_owner_sub: NonBlank | None = None
    demo_caregiver_sub: NonBlank | None = None
    bedrock_model_id: NonBlank | None = None
    bedrock_region: NonBlank | None = None
    bedrock_guardrail_id: NonBlank | None = None
    bedrock_guardrail_version: NonBlank | None = None
    weather_api_key: SecretStr | None = Field(default=None, repr=False, exclude=True)
    sns_topic_arn: NonBlank | None = None
    sns_recipient_sub: NonBlank | None = None

    @field_validator("sqlite_path")
    @classmethod
    def resolve_sqlite_path(cls, path: Path) -> Path:
        if not path.name:
            raise ValueError("SQLITE_PATH must name a database file")
        return (BACKEND_DIR / path).resolve()

    @field_validator("allowed_origins")
    @classmethod
    def validate_origins(cls, origins: tuple[str, ...]) -> tuple[str, ...]:
        for origin in origins:
            url = AnyHttpUrl(origin)
            if (
                "*" in origin
                or "@" in origin
                or url.path != "/"
                or url.query is not None
                or url.fragment is not None
                or str(url) != origin + "/"
            ):
                raise ValueError("ALLOWED_ORIGINS requires exact HTTP(S) origins")
        return origins

    @model_validator(mode="after")
    def check_environment(self) -> Self:
        if "AWS_LAMBDA_FUNCTION_NAME" in os.environ and self.app_env != "aws":
            raise ValueError("Lambda requires APP_ENV=aws")
        if self.app_env == "local":
            if self.data_backend != "sqlite":
                raise ValueError("Local development requires DATA_BACKEND=sqlite")
        else:
            if self.data_backend != "dynamodb" or not self.dynamodb_table:
                raise ValueError("AWS requires DATA_BACKEND=dynamodb and DYNAMODB_TABLE")
            if not self.cognito_issuer or not self.cognito_client_id:
                raise ValueError("AWS requires COGNITO_ISSUER and COGNITO_CLIENT_ID")
            issuer = AnyHttpUrl(self.cognito_issuer)
            if (
                issuer.scheme != "https"
                or issuer.username is not None
                or issuer.password is not None
                or issuer.query is not None
                or issuer.fragment is not None
                or not issuer.path.strip("/")
            ):
                raise ValueError("COGNITO_ISSUER must be an HTTPS user pool URL")
            if any(not origin.startswith("https://") for origin in self.allowed_origins):
                raise ValueError("AWS requires explicit HTTPS frontend origins")
            if self.demo_enabled:
                pair = (self.demo_owner_sub, self.demo_caregiver_sub)
                if not all(pair) or pair[0] == pair[1] or any(
                    uid.startswith("fictional-") for uid in pair
                ):
                    raise ValueError("AWS demos require two distinct provisioned Cognito subjects")

        if bool(self.bedrock_model_id) != bool(self.bedrock_region):
            raise ValueError("Configure BEDROCK_MODEL_ID and BEDROCK_REGION together")
        if bool(self.bedrock_guardrail_id) != bool(self.bedrock_guardrail_version):
            raise ValueError("Configure both Bedrock guardrail ID and version")
        if self.bedrock_guardrail_id and not self.bedrock_model_id:
            raise ValueError("Bedrock guardrails require a configured model")
        return self


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Load once per process. Never load a packaged local .env on Lambda."""
    env_file = None if "AWS_LAMBDA_FUNCTION_NAME" in os.environ else BACKEND_DIR / ".env"
    return Settings(_env_file=env_file)
