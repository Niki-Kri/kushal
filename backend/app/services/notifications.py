"""Optional, at-most-once SNS notice to one explicitly approved private topic."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from time import time

from botocore.exceptions import BotoCoreError, ClientError

from ..repositories.base import FamilyScope, WriteConflict
from ..schemas import ResourceId, Subject
from . import care


@dataclass(frozen=True)
class Destination:
    """Provision only after validating consent and exclusive topic subscription."""

    subject: Subject
    topic_arn: str
    origin: str


def notify(service: care.CareService, scope: FamilyScope, pid: ResourceId, aid: ResourceId,
           destination: Destination | None, client) -> str:
    """A failed publish never rolls back the in-app alert or triggers a blind retry."""
    if (scope.demo or not destination or not destination.topic_arn or not client
            or not destination.origin.startswith("https://")):
        return "suppressed"
    try:
        with service.repository.transaction() as tx:
            row = tx.get(care._key(scope, "alert", aid, pid))
            if not row or row.data["status"] != "new" or row.data.get("notice_claimed"):
                return "suppressed"
            if datetime.now(UTC) - datetime.fromisoformat(row.data["created_at"]) > timedelta(hours=1):
                return "suppressed"
            profile = tx.get(care._key(scope, "profile", pid, pid))
            if not profile:
                return "suppressed"
            policy = care._Profile.model_validate(profile.data)
            eligible = service._alert_members(tx, scope, policy, int(time()) + 30)
            if not any(access.principal.subject == destination.subject and
                       service._alert_view(tx, scope, access, row) for access in eligible):
                return "suppressed"
            tx.put(row.key, row.data | {"notice_claimed": True}, expected_token=row.token)
    except WriteConflict:
        return "suppressed"
    try:
        client.publish(TopicArn=destination.topic_arn,
                       Message=f"Sign in to Kushal to review an update. {destination.origin}/")
    except (ClientError, BotoCoreError):
        return "failed"
    return "submitted"
