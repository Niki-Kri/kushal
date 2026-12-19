"""Authenticated, read-only assistant endpoint."""

from fastapi import APIRouter, Depends
from pydantic import with_config
from typing_extensions import NotRequired, TypedDict

from ..config import get_settings
from ..schemas import ErrorResponse, NonBlank, ResourceId
from ..services.assistant import AssistantResponse, ask
from .families import Actor, Service, _private_response


@with_config(extra="forbid", strict=True)
class AssistantRequest(TypedDict):
    message: NonBlank
    profile_id: NotRequired[ResourceId]
    language: NotRequired[NonBlank]


router = APIRouter(tags=["Assistant"], dependencies=[Depends(_private_response)],
                   responses={n: {"model": ErrorResponse} for n in (400,401,403,404,422,429,500,503)})


@router.post("/families/{family_id}/assistant/messages", operation_id="askAssistant",
             response_model=AssistantResponse)
def ask_assistant(family_id: ResourceId, body: AssistantRequest, actor: Actor, service: Service):
    return ask(service, get_settings(), actor, family_id, **body)
