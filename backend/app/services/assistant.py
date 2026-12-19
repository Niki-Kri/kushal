"""Read-only English task summaries. Never send prompts, notes, titles or IDs."""

import re
import unicodedata
from dataclasses import dataclass
from typing import Literal

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError, ConnectTimeoutError, ReadTimeoutError

from ..config import Settings
from ..schemas import APIModel, EvidenceReference, NonBlank
from . import care


class AssistantResponse(APIModel):
    status: Literal["answered", "insufficient_information", "refused", "unavailable"]
    answer: NonBlank | None
    source: Literal["bedrock", "local_fallback"] | None
    references: list[EvidenceReference]
    limitations: list[NonBlank]


def _empty(status, message):
    return AssistantResponse(status=status, answer=None, source=None, references=[],
                             limitations=[message])


@dataclass(frozen=True)
class Fact:
    scope: care.FamilyScope
    task_id: str
    token: str
    text: str


def _fact(service, actor, fid, pid, intent):
    with service._family(actor, fid) as (tx, scope, member, _):
        if pid is None:
            permitted = [g.profile_id for g in member.profile_grants
                         if service._profile_access(tx, scope, member, actor, g.profile_id)
                         .allows("assistant.use")]
            if not permitted:
                care._deny()
            if len(permitted) != 1:
                return None
            pid = permitted[0]
        access = service._profile_access(tx, scope, member, actor, pid)
        access.require("assistant.use")
        if not intent:
            return None
        access.require("task.read")
        now = care._instant_key(care._utc(care._now()))
        tasks = []
        for row in care._rows(tx.list_records, scope, "task", profile_id=pid):
            task = care._task_view(access, row.data)
            if task is None:
                continue
            due = care._instant_key(task["due_at"])
            if intent == "next":
                if due > now and task["status"] == "pending":
                    tasks.append((due, row))
            elif due <= now and task["routine_summary"]["routine_type"] == "check_in":
                tasks.append((due, row))
        if not tasks:
            return None
        select = min if intent == "next" else max
        _, row = select(tasks, key=lambda pair: (pair[0], pair[1].key.record_id))
        task = row.data
        if intent == "next":
            text = f"The next recorded task is due at {task['due_at']}."
        elif task["status"] == "completed":
            text = f"The latest due check-in was recorded as completed at {task['completed_at']}."
        elif task["status"] == "skipped":
            text = "The latest due check-in was marked as skipped."
        else:
            text = "There is no recorded confirmation for the latest due check-in."
        return Fact(scope, row.key.record_id, row.token, text)


def _render(settings, fact):
    if not settings.bedrock_model_id or not fact.scope.demo:
        return "local_fallback", fact.text
    # The model can only choose an exact, semantically equivalent formulation.
    choices = [fact.text, "According to the care record, " + fact.text[0].lower() + fact.text[1:]]
    opts = {}
    if settings.bedrock_guardrail_id:
        opts["guardrailConfig"] = dict(guardrailIdentifier=settings.bedrock_guardrail_id,
                                       guardrailVersion=settings.bedrock_guardrail_version)
    try:
        client = boto3.client("bedrock-runtime", region_name=settings.bedrock_region,
                              config=Config(connect_timeout=2, read_timeout=5,
                                            retries={"total_max_attempts": 1}))
        result = client.converse(
            modelId=settings.bedrock_model_id,
            messages=[{"role": "user", "content": [{"text":
                "Return the clearest caregiver summary verbatim from these choices. "
                "Output one line only.\n" + "\n".join(choices)}]}],
            inferenceConfig={"maxTokens": 96}, **opts,
        )
        if result["stopReason"] != "end_turn":
            return "refused", None
        content, = result["output"]["message"]["content"]
        answer = content["text"].strip()
        return ("bedrock", answer) if answer in choices else ("refused", None)
    except (ConnectTimeoutError, ReadTimeoutError, TimeoutError):
        return "unavailable", None
    except ClientError as exc:
        if exc.response["Error"]["Code"] in {"ServiceUnavailableException", "ThrottlingException"}:
            return "local_fallback", fact.text
        return "unavailable", None
    except (BotoCoreError, KeyError, TypeError, ValueError, AttributeError):
        return "unavailable", None


def ask(service, settings: Settings, actor, fid, message, profile_id=None, language="en"):
    text = " ".join(unicodedata.normalize("NFKC", message).casefold().split()).rstrip("?.")
    intent = None
    if language.lower() == "en":
        if re.fullmatch(r"(?:was|is) (?:the |her |his )?(?:latest )?check[ -]?in confirmed", text):
            intent = "check"
        if re.fullmatch(r"(?:what|when) is (?:my|her|his|the) next (?:activity|task|routine)", text):
            intent = "next"
    fact = _fact(service, actor, fid, profile_id, intent)
    if not intent:
        return _empty("refused", "I can only summarize the next task or check-in in English. "
                      "For medical advice contact a clinician. For urgent concerns contact "
                      "local emergency services immediately. Do not wait for Kushal.")
    if not fact:
        return _empty("insufficient_information", "Select one profile with a relevant task record.")
    source, answer = _render(settings, fact)
    if not answer:
        return _empty(source, "The assistant could not provide a verified response.")
    # A grant, task or session can change during network I/O.
    if _fact(service, actor, fid, profile_id, intent) != fact:
        return _empty("unavailable", "The context changed. Refresh and ask again.")
    return AssistantResponse(
        status="answered", answer=answer, source=source,
        references=[EvidenceReference(type="task", id=fact.task_id)],
        limitations=["Deterministic summary. Bedrock unavailable for this context."]
        if source == "local_fallback" else [],
    )
