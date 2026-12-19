"""Storage contract shared by SQLite and DynamoDB.

Only trusted services construct scopes. They must authorize each operation and
filter records before forming public pages, summaries or replay responses.
"""

from abc import ABC, abstractmethod
from contextlib import AbstractContextManager
from dataclasses import dataclass, field
from typing import Literal, Self

from pydantic import ConfigDict, Field, JsonValue, model_validator

from ..schemas import APIModel, Cursor, Instant, NonBlank, ResourceId, Subject


class RepositoryError(Exception):
    """Storage failure. Never expose adapter diagnostics to clients."""


class WriteConflict(RepositoryError):
    """A precondition failed. Recheck authority and state before deciding why."""


class _Key(APIModel):
    model_config = ConfigDict(frozen=True)


class DemoRevision(_Key):
    session_id: ResourceId
    revision: int = Field(ge=1)


class FamilyScope(_Key):
    family_id: ResourceId
    demo: DemoRevision | None = None


type FamilyKind = Literal["family", "membership", "audit", "demo_session"]
type ProfileKind = Literal[
    "profile", "routine", "task", "observation", "environment", "alert",
    "timeline", "restoration", "alert_dedupe",
]


class RecordKey(_Key):
    scope: FamilyScope
    kind: FamilyKind | ProfileKind
    record_id: NonBlank  # Memberships use opaque subjects, not resource UUIDs.
    profile_id: ResourceId | None = None

    @model_validator(mode="after")
    def check_scope(self) -> Self:
        family_level = self.kind in ("family", "membership", "audit", "demo_session")
        if family_level != (self.profile_id is None):
            raise ValueError("Record kind and profile scope do not match")
        if self.kind == "family" and self.record_id != self.scope.family_id:
            raise ValueError("Family key must identify its own scope")
        if self.kind == "profile" and self.record_id != self.profile_id:
            raise ValueError("Profile key must identify its own scope")
        if self.kind == "demo_session":
            if self.scope.demo is None or self.record_id != self.scope.demo.session_id:
                raise ValueError("Session key must identify its own demo")
        return self


class ReplayKey(_Key):
    actor: Subject
    operation: Literal[
        "createObservation", "completeTask", "createDemoSession",
        "simulateScenario", "resetDemoSession",
    ]
    key: NonBlank = Field(repr=False)
    scope: FamilyScope | None = None
    target_id: ResourceId | None = None

    @model_validator(mode="after")
    def check_target(self) -> Self:
        if self.operation == "createDemoSession":
            if self.scope is not None or self.target_id is not None:
                raise ValueError("Session creation uses creator scope only")
        elif self.scope is None or self.target_id is None:
            raise ValueError("A scoped replay requires a family and target")
        elif self.operation in ("simulateScenario", "resetDemoSession"):
            if self.scope.demo is None or self.scope.demo.session_id != self.target_id:
                raise ValueError("Use the original session and expected revision")
        return self


type Document = dict[str, JsonValue]


@dataclass(frozen=True, slots=True)
class Record:
    """Detached storage snapshot. The token is private, separate from API versions."""

    key: RecordKey = field(repr=False)
    token: str = field(repr=False)
    data: Document = field(repr=False)


class Replay(APIModel):
    """Private C07 decision. A pending claim has no status or body yet."""

    model_config = ConfigDict(frozen=True)

    fingerprint: NonBlank = Field(repr=False)
    expires_at: Instant
    status: Literal[200, 201] | None = None
    body: Document | None = Field(default=None, repr=False)

    @model_validator(mode="after")
    def check_outcome(self) -> Self:
        if (self.status is None) != (self.body is None):
            raise ValueError("A completed replay requires both status and body")
        return self


class Query(APIModel):
    """Internal continuation only. Adapters bind cursors to scope, filters and order."""

    limit: int = Field(default=20, ge=1, le=100)
    cursor: Cursor | None = Field(default=None, repr=False)


@dataclass(frozen=True, slots=True)
class Batch:
    records: tuple[Record, ...]
    next_cursor: str | None = field(default=None, repr=False)


class Transaction(ABC):
    """One consistent unit of work. Reads used for authorization guard writes.

    Adapters must verify the persisted family/demo association even when demo
    is omitted, and enforce expiry and active revision at commit. The private
    replay lookup alone can address an older revision for the C07 reset rule.
    """

    @abstractmethod
    def get(self, key: RecordKey) -> Record | None:
        """Match the entire scoped key. Return None for an absent record."""

    @abstractmethod
    def memberships(self, subject: Subject, *, page: Query) -> Batch:
        """Find active memberships by subject, ordered by family ID."""

    @abstractmethod
    def list_records(
        self,
        scope: FamilyScope,
        kind: FamilyKind | ProfileKind,
        *,
        page: Query,
        profile_id: ResourceId | None = None,
        start_at: Instant | None = None,
        end_at: Instant | None = None,
    ) -> Batch:
        """Query one family, optionally one profile, over [start_at, end_at).

        Order history by event instant descending then ID descending. Use
        stable ID order for collections without a chronological order.
        """

    @abstractmethod
    def put(self, key: RecordKey, data: Document, *, expected_token: str | None) -> None:
        """Insert only if absent for None, otherwise require an exact token.

        Reject conflicting embedded identifiers. Assign a fresh token on
        every write, including recreation. Never overwrite unconditionally.
        """

    @abstractmethod
    def delete(self, key: RecordKey, *, expected_token: str) -> None:
        """Remove only the matching record and token after a safe removal check."""

    @abstractmethod
    def get_replay(self, key: ReplayKey) -> Replay | None:
        """Read a private decision. Retention never authorizes disclosure."""

    @abstractmethod
    def put_replay(self, key: ReplayKey, decision: Replay) -> None:
        """Claim an unused key or complete its matching pending fingerprint.

        Retain decisions for at least 24 hours. Commit successful outcomes
        with their mutations and never replace an unexpired completed result.
        """


class Repository(ABC):
    @abstractmethod
    def transaction(self) -> AbstractContextManager[Transaction]:
        """Commit all changes on normal exit and roll back on any failure.

        Serialize conflicting reads and writes or raise WriteConflict. Include
        permission checks, versions, deduplication, history, timeline, audit
        and replay decisions in the same atomic operation. Never retry blindly.
        """

    @abstractmethod
    def due_tasks(self, through: Instant, *, page: Query) -> Batch:
        """Trusted scheduler only. Return indexed candidates by due time and ID.

        Recheck each candidate's scope, revision, status and grace period in
        a transaction before changing state.
        """
