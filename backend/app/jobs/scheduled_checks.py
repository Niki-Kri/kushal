"""Trusted EventBridge rule target for routine, grace-period and alert checks.

Restrict Lambda invocation to the configured rule in SAM. Event fields never
select a tenant, authorize an operation, supply measurements or set the clock.
"""

from collections.abc import Callable, Iterable
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from ..config import get_settings
from ..core.exceptions import APIError, ErrorCode
from ..core.security import _LOCAL_SUBJECTS
from ..intelligence.baselines import Window, WindowTotal
from ..repositories.base import FamilyScope, RecordKey, WriteConflict
from ..schemas import ResourceId, Subject
from ..services import care


type Coverage = Callable[[FamilyScope, ResourceId, Window], Iterable[WindowTotal]]


@dataclass(slots=True)
class CheckResult:
    """Aggregate counters only. No family, profile or clinical data in job output."""

    occurrences_created: int = 0
    pending_checked: int = 0
    marked_unconfirmed: int = 0
    windows_checked: int = 0
    conflicts: int = 0
    notifications_submitted: int = 0
    notifications_failed: int = 0


@contextmanager
def _candidate(result: CheckResult):
    """A reset or concurrent change should not starve other profiles."""
    try:
        yield
    except WriteConflict:
        result.conflicts += 1
    except APIError as exc:
        if exc.code != ErrorCode.RESOURCE_NOT_FOUND:
            raise
        result.conflicts += 1


def _active_scopes(service: care.CareService, subjects: Iterable[Subject]) -> set[FamilyScope]:
    # The P0 repository indexes active memberships by provisioned subject.
    # Multiple participants in the same family must not multiply the work.
    with service.repository.transaction() as tx:
        return {
            row.key.scope
            for subject in subjects
            for row in care._rows(tx.memberships, subject)
            if service.demo_enabled or row.key.scope.demo is None
        }


def _generate(service: care.CareService, scope: FamilyScope, now: datetime, result: CheckResult):
    # Close the read transaction before the service opens its write transactions.
    with service.repository.transaction() as tx:
        routines = [
            (row.key, row.data["timezone"])
            for row in care._rows(tx.list_records, scope, "routine")
            if row.data["active"]
        ]
    for key, timezone in routines:
        today = now.astimezone(ZoneInfo(timezone)).date()
        with _candidate(result):
            result.occurrences_created += service.generate_occurrences(
                scope, key.profile_id, key.record_id, today,
            )


def _check_in_windows(
    service: care.CareService, scope: FamilyScope, now: datetime,
) -> set[tuple[ResourceId, Window]]:
    """Recover interrupted runs from the durable unconfirmed events of the last day."""
    windows = set()
    with service.repository.transaction() as tx:
        for event in care._rows(
            tx.list_records, scope, "timeline", start_at=care._utc(now - timedelta(days=1)),
        ):
            if event.data["event_type"] != "task_unconfirmed":
                continue
            pid = event.key.profile_id
            key = RecordKey(scope=scope, profile_id=pid, kind="task",
                            record_id=event.data["referenced_id"])
            row = tx.get(key)
            if row is None:
                continue
            task = row.data
            if (task["status"] != "unconfirmed" or task.get("superseded")
                    or task["routine_summary"]["routine_type"] != "check_in"):
                continue
            # Use the original schedule, never the retry time, for a stable group.
            # Keep the due instant inside [start, end) even with zero or long grace.
            due = datetime.fromisoformat(task["due_at"])
            duration = timedelta(hours=2)
            end = due + timedelta(minutes=min(120, max(1, task["grace_minutes"])))
            if end <= now:
                windows.add((pid, Window(start=end - duration, end=end)))
    return windows


def run_scheduled_checks(
    service: care.CareService, *, subjects: Iterable[Subject] = _LOCAL_SUBJECTS,
    coverage: Coverage | None = None,
    send_notice: Callable[[FamilyScope, ResourceId, ResourceId], str] | None = None,
) -> CheckResult:
    """Run one sweep. Only a trusted backend can establish complete observation totals."""
    now = care._now().astimezone(UTC)
    result = CheckResult()
    scopes = _active_scopes(service, subjects)
    for scope in scopes:
        with _candidate(result):
            _generate(service, scope, now, result)

    # Keep one cutoff for the whole indexed scan. CareService rechecks each
    # candidate's current status, original grace, revision and consent on write.
    for row in care._rows(service.repository.due_tasks, care._utc(now)):
        key = row.key
        if key.scope not in scopes:
            continue
        result.pending_checked += 1
        with _candidate(result):
            if service.mark_unconfirmed(key.scope, key.profile_id, key.record_id):
                result.marked_unconfirmed += 1

    # Finish all transitions before context evaluation, including across pages.
    # A retry finds the same window even if the prior run stopped after marking.
    for scope in scopes:
        with _candidate(result):
            windows = _check_in_windows(service, scope, now)
            for pid, window in sorted(windows, key=lambda item: (item[0], item[1].end)):
                with _candidate(result):
                    totals = coverage(scope, pid, window) if coverage else ()
                    aid = service.persist_context_alert(scope, pid, window, totals=totals)
                    result.windows_checked += 1
                    if aid and send_notice and not scope.demo:
                        outcome = send_notice(scope, pid, aid)
                        result.notifications_submitted += outcome == "submitted"
                        result.notifications_failed += outcome == "failed"
    return result


def lambda_handler(event: dict, context) -> dict[str, int]:
    """Single scheduled rule entry point. IAM controls invocation, not event contents."""
    if (not isinstance(event, dict) or event.get("source") != "aws.events"
            or event.get("detail-type") != "Scheduled Event" or event.get("detail") != {}):
        raise ValueError("Expected a scheduled EventBridge invocation")
    settings = get_settings()
    from ..main import build_service

    service = build_service(settings)
    subjects = service.demo_pair or ()
    if settings.app_env == "local":
        subjects = _LOCAL_SUBJECTS
    send = None
    if settings.app_env == "aws" and settings.sns_topic_arn and settings.sns_recipient_sub:
        import boto3
        from botocore.config import Config
        from ..services.notifications import Destination, notify

        destination = Destination(settings.sns_recipient_sub, settings.sns_topic_arn,
                                  settings.allowed_origins[0])
        sns = boto3.client("sns", config=Config(retries={"total_max_attempts": 1}))

        def send(scope, pid, aid):
            return notify(service, scope, pid, aid, destination, sns)

    return asdict(run_scheduled_checks(service, subjects=subjects, send_notice=send))
