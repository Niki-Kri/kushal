"""Isolated demo operations. All authority and participants come from the server."""

from typing import Annotated

from fastapi import APIRouter, Depends, Header, Request
from pydantic import Field

from ..core.exceptions import APIError, ErrorCode
from ..schemas import (
    APIModel, DemoSummary, ErrorResponse, EvidenceReference, NonBlank, ResourceId, Scenario, Subject,
)
from ..services.demo import execute
from .families import Actor, Service, _private_response


class DemoSession(DemoSummary):
    permitted_participants: list[Subject] = Field(min_length=2, max_length=2)


class Reset(APIModel):
    expected_revision: int = Field(ge=1)


class Simulate(Reset):
    scenario: Scenario


class SimulationResult(APIModel):
    session_id: ResourceId
    revision: int = Field(ge=1)
    scenario: Scenario
    evidence: list[EvidenceReference]


Key = Annotated[NonBlank, Header(alias="Idempotency-Key")]
router = APIRouter(prefix="/demo/sessions", tags=["Demo"], dependencies=[Depends(_private_response)],
                   responses={n: {"model": ErrorResponse} for n in (400,401,403,404,409,422,429,500,503)})


async def _empty(request: Request):
    if await request.body():
        raise APIError(ErrorCode.VALIDATION_ERROR)


@router.post("", operation_id="createDemoSession", response_model=DemoSession,
             status_code=201, dependencies=[Depends(_empty)])
def create_session(actor: Actor, service: Service, key: Key):
    return execute(service, actor, key)


@router.post("/{session_id}/simulate", operation_id="simulateScenario", response_model=SimulationResult)
def simulate(session_id: ResourceId, body: Simulate, actor: Actor, service: Service, key: Key):
    return execute(service, actor, key, session_id=session_id, **body.model_dump())


@router.post("/{session_id}/reset", operation_id="resetDemoSession", response_model=DemoSession)
def reset(session_id: ResourceId, body: Reset, actor: Actor, service: Service, key: Key):
    return execute(service, actor, key, session_id=session_id, **body.model_dump())
