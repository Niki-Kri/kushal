"""File-backed local storage. One connection and one lock per unit of work."""

import json
import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

from cryptography.fernet import Fernet, InvalidToken
from pydantic import TypeAdapter

from ..config import get_settings
from ..schemas import Instant, ResourceId, Subject
from .base import (
    Batch, DemoRevision, Document, FamilyKind, FamilyScope, ProfileKind, Query,
    Record, RecordKey, Replay, ReplayKey, Repository, RepositoryError, Transaction,
    WriteConflict,
)


class InvalidCursor(RepositoryError):
    """The service should return INVALID_CURSOR and restart without a cursor."""


_SCHEMA = """
CREATE TABLE IF NOT EXISTS records (
    family TEXT NOT NULL, session TEXT NOT NULL, rev INTEGER NOT NULL,
    kind TEXT NOT NULL, profile TEXT NOT NULL, rid TEXT NOT NULL,
    stamp TEXT NOT NULL, token TEXT NOT NULL, data TEXT NOT NULL,
    expires TEXT, pair TEXT,
    PRIMARY KEY (family, rev, kind, rid),
    CHECK ((session = '' AND rev = 0) OR (session <> '' AND rev > 0)),
    CHECK (json_valid(data) AND json_type(data) = 'object')
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS demo_family ON records(family)
    WHERE kind = 'demo_session';
CREATE UNIQUE INDEX IF NOT EXISTS demo_id ON records(session)
    WHERE kind = 'demo_session';
CREATE INDEX IF NOT EXISTS demo_pair ON records(pair, expires)
    WHERE kind = 'demo_session';
CREATE INDEX IF NOT EXISTS history ON records(family, rev, kind, stamp, rid);
CREATE INDEX IF NOT EXISTS profile_history
    ON records(family, rev, kind, profile, stamp, rid);
CREATE INDEX IF NOT EXISTS member_lookup ON records(rid, family)
    WHERE kind = 'membership';
CREATE INDEX IF NOT EXISTS task_due ON records(stamp, rid, family)
    WHERE kind = 'task' AND json_extract(data, '$.status') = 'pending';
CREATE TABLE IF NOT EXISTS replays (
    scope_key TEXT PRIMARY KEY, decision TEXT NOT NULL, retain_until TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS replay_expiry ON replays(retain_until);
"""

_IDS = {
    "family": "family_id", "membership": "user_id", "profile": "profile_id",
    "routine": "routine_id", "task": "task_id", "observation": "observation_id",
    "environment": "reading_id", "alert": "alert_id", "timeline": "event_id",
    "audit": "event_id", "demo_session": "session_id",
    "restoration": "authorization_id", "alert_dedupe": "dedupe_key",
}
_TIMES = {
    "observation": "occurred_at", "environment": "observed_at", "task": "due_at",
    "timeline": "created_at", "alert": "created_at", "audit": "time",
}
_INSTANT = TypeAdapter(Instant)
_DOCUMENT = TypeAdapter(Document)
_MATCH = "family=? AND session=? AND rev=? AND kind=? AND profile=? AND rid=?"


def _stamp(value: Instant) -> str:
    # Sort UTC instants lexically, preserving arbitrary fractional precision.
    raw = _INSTANT.validate_python(value)[:-1].upper()
    return raw.rstrip("0").rstrip(".") if "." in raw else raw


def _now() -> str:
    return _stamp(datetime.now(UTC).isoformat().replace("+00:00", "Z"))


def _scope(scope: FamilyScope) -> tuple[str, str, int]:
    demo = scope.demo
    return scope.family_id, demo.session_id if demo else "", demo.revision if demo else 0


def _key(key: RecordKey) -> tuple:
    return (*_scope(key.scope), key.kind, key.profile_id or "", key.record_id)


def _record(row: sqlite3.Row) -> Record:
    demo = None
    if row["session"]:
        demo = DemoRevision(session_id=row["session"], revision=row["rev"])
    key = RecordKey(
        scope=FamilyScope(family_id=row["family"], demo=demo),
        kind=row["kind"], profile_id=row["profile"] or None, record_id=row["rid"],
    )
    return Record(key, row["token"], json.loads(row["data"]))


class _SQLiteTransaction(Transaction):
    def __init__(self, db: sqlite3.Connection, cursors: Fernet):
        self.db = db
        self.cursors = cursors
        self.deadline: str | None = None

    def _guard(self, scope: FamilyScope) -> None:
        session = self.db.execute(
            "SELECT * FROM records WHERE family=? AND kind='demo_session'",
            (scope.family_id,),
        ).fetchone()
        if session is None and scope.demo is None:
            return
        if not session or _scope(scope) != (
            session["family"], session["session"], session["rev"]
        ):
            raise WriteConflict("Inactive scope")
        self._check_expiry(session["expires"])

    def _check_expiry(self, expires: str) -> None:
        if expires <= _now():
            raise WriteConflict("Expired scope")
        if self.deadline is None or expires < self.deadline:
            self.deadline = expires

    def get(self, key: RecordKey) -> Record | None:
        self._guard(key.scope)
        row = self.db.execute("SELECT * FROM records WHERE " + _MATCH, _key(key)).fetchone()
        return _record(row) if row else None

    def _page(
        self, where: str, args: list, order: tuple[str, ...], page: Query,
        *, descending: bool = False, active_only: bool = False,
    ) -> Batch:
        # SQL fragments and sort columns are private constants. Bind all values.
        binding = [where, args.copy(), list(order), descending, page.limit]
        columns = ", ".join("r." + name for name in order)
        direction = " DESC" if descending else " ASC"
        sort = ", ".join("r." + name + direction for name in order)
        if page.cursor:
            try:
                previous, anchor = json.loads(self.cursors.decrypt(page.cursor))
            except (InvalidToken, ValueError):
                raise InvalidCursor() from None
            if previous != binding:
                raise InvalidCursor()
            comparison = "<" if descending else ">"
            where += f" AND ({columns}) {comparison} ({','.join('?' for _ in order)})"
            args.extend(anchor)
        if active_only:
            where += """ AND (r.rev=0 OR EXISTS (
                SELECT 1 FROM records d WHERE d.kind='demo_session'
                AND d.family=r.family AND d.session=r.session
                AND d.rev=r.rev AND d.expires>?
            ))"""
            args.append(_now())
        rows = self.db.execute(
            f"SELECT r.* FROM records r WHERE {where} ORDER BY {sort} LIMIT ?",
            [*args, page.limit + 1],
        ).fetchall()
        cursor = None
        if len(rows) > page.limit:
            rows.pop()
            anchor = [rows[-1][name] for name in order]
            cursor = self.cursors.encrypt(json.dumps([binding, anchor]).encode()).decode()
        records = tuple(map(_record, rows))
        if active_only:
            for record in records:
                if record.key.scope.demo:
                    self._guard(record.key.scope)
        return Batch(records, cursor)

    def memberships(self, subject: Subject, *, page: Query) -> Batch:
        return self._page(
            "r.kind='membership' AND r.rid=? AND json_type(r.data,'$.active')='true'",
            [subject], ("family",), page, active_only=True,
        )

    def due_tasks(self, through: Instant, page: Query) -> Batch:
        return self._page(
            """r.kind='task' AND json_extract(r.data,'$.status')='pending'
               AND coalesce(json_extract(r.data,'$.superseded'),0)=0 AND r.stamp<=?""",
            [_stamp(through)], ("stamp", "rid", "family"), page, active_only=True,
        )

    def list_records(
        self, scope: FamilyScope, kind: FamilyKind | ProfileKind, *, page: Query,
        profile_id: ResourceId | None = None, start_at: Instant | None = None,
        end_at: Instant | None = None,
    ) -> Batch:
        self._guard(scope)
        where = "r.family=? AND r.session=? AND r.rev=? AND r.kind=?"
        args = [*_scope(scope), kind]
        if profile_id is not None:
            where += " AND r.profile=?"
            args.append(profile_id)
        if start_at is not None and end_at is not None and _stamp(start_at) >= _stamp(end_at):
            raise ValueError("Invalid time range")
        if start_at is not None:
            where += " AND r.stamp>=?"
            args.append(_stamp(start_at))
        if end_at is not None:
            where += " AND r.stamp<?"
            args.append(_stamp(end_at))
        history = kind in _TIMES
        return self._page(
            where, args, ("stamp", "rid") if history else ("rid",), page,
            descending=history,
        )

    def _session_fields(
        self, key: RecordKey, data: Document, expected_token: str | None,
    ) -> tuple[str, str]:
        """Create the session first. Reset by replacing it with the next revision."""
        family, session, rev = _scope(key.scope)
        expires = _stamp(data.get("expires_at"))
        self._check_expiry(expires)
        participants = data.get("permitted_participants")
        if (
            not isinstance(participants, list) or len(participants) != 2
            or not all(isinstance(p, str) and p.strip() for p in participants)
            or participants[0] == participants[1] or data.get("owner_user_id") not in participants
            or type(data.get("revision")) is not int or data["revision"] != rev
        ):
            raise ValueError("Invalid demo session")
        pair = json.dumps(sorted(participants))
        if expected_token is None:
            if rev != 1 or self.db.execute(
                """SELECT 1 FROM records WHERE family=? OR
                   (kind='demo_session' AND pair=? AND expires>?) LIMIT 1""",
                (family, pair, _now()),
            ).fetchone():
                raise WriteConflict("Demo scope already in use")
            if datetime.fromisoformat(data["expires_at"]) > datetime.now(UTC) + timedelta(days=1):
                raise ValueError("Demo lifetime exceeds 24 hours")
        else:
            old = self.db.execute(
                """SELECT data FROM records WHERE family=? AND session=? AND rev=?
                   AND kind='demo_session' AND token=? AND expires=? AND pair=?""",
                (family, session, rev - 1, expected_token, expires, pair),
            ).fetchone()
            if not old or json.loads(old["data"])["owner_user_id"] != data["owner_user_id"]:
                raise WriteConflict("Invalid reset")
        return expires, pair

    def put(self, key: RecordKey, data: Document, *, expected_token: str | None) -> None:
        data = _DOCUMENT.validate_python(data, strict=True)
        identifiers = {"family_id": key.scope.family_id, _IDS[key.kind]: key.record_id}
        if key.profile_id:
            identifiers["profile_id"] = key.profile_id
        demo = key.scope.demo
        identifiers.update(
            session_id=demo.session_id if demo else None,
            demo_revision=demo.revision if demo else None,
        )
        if any(data.get(k, v) != v for k, v in identifiers.items()):
            raise ValueError("Record identifiers disagree with storage scope")
        expires = pair = None
        if key.kind == "demo_session":
            expires, pair = self._session_fields(key, data, expected_token)
        else:
            self._guard(key.scope)
        stamp = _stamp(data.get(_TIMES[key.kind])) if key.kind in _TIMES else ""
        values = (stamp, uuid4().hex, json.dumps(data, allow_nan=False), expires, pair)
        if expected_token is None:
            inserted = self.db.execute(
                "INSERT INTO records VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
                (*_key(key), *values),
            )
            if not inserted.rowcount:
                raise WriteConflict("Record already exists")
        else:
            family, session, rev, kind, profile, rid = _key(key)
            previous = rev - 1 if kind == "demo_session" else rev
            changed = self.db.execute(
                "UPDATE records SET stamp=?,token=?,data=?,expires=?,pair=?,rev=? WHERE "
                + _MATCH + " AND token=?",
                (*values, rev, family, session, previous, kind, profile, rid, expected_token),
            )
            if not changed.rowcount:
                raise WriteConflict("Record changed or absent")

    def delete(self, key: RecordKey, *, expected_token: str) -> None:
        if key.kind == "demo_session":
            raise WriteConflict("Session isolation must survive expiry")
        self._guard(key.scope)
        if not self.db.execute(
            "DELETE FROM records WHERE " + _MATCH + " AND token=?", (*_key(key), expected_token)
        ).rowcount:
            raise WriteConflict("Record changed or absent")

    def _lookup_replay(self, key: ReplayKey) -> Replay | None:
        row = self.db.execute(
            "SELECT decision FROM replays WHERE scope_key=? AND retain_until>?",
            (key.model_dump_json(), _now()),
        ).fetchone()
        return Replay.model_validate_json(row[0]) if row else None

    def get_replay(self, key: ReplayKey) -> Replay | None:
        # Successful resets use the original key but require the resulting scope.
        decision = self._lookup_replay(key)
        self._guard_replay(key, decision)
        return decision

    def _guard_replay(self, key: ReplayKey, decision: Replay | None) -> None:
        if key.scope:
            scope = key.scope
            if key.operation == "resetDemoSession" and decision and decision.status is not None:
                demo = scope.demo
                scope = FamilyScope(
                    family_id=scope.family_id,
                    demo=DemoRevision(session_id=demo.session_id, revision=demo.revision + 1),
                )
            self._guard(scope)

    def put_replay(self, key: ReplayKey, decision: Replay) -> None:
        self._guard_replay(key, decision)
        # Completion may already have advanced the session in this transaction.
        previous = self._lookup_replay(key)
        if previous and (
            previous.status is not None or decision.status is None
            or previous.fingerprint != decision.fingerprint
        ):
            raise WriteConflict("Replay already claimed")
        minimum = (datetime.now(UTC) + timedelta(days=1)).isoformat().replace("+00:00", "Z")
        until = max(_stamp(minimum), _stamp(decision.expires_at))
        self.db.execute(
            "INSERT OR REPLACE INTO replays VALUES (?,?,?)",
            (key.model_dump_json(), decision.model_dump_json(), until),
        )


class SQLiteRepository(Repository):
    """Reuse one instance locally. Restart pagination after a process restart."""

    def __init__(self, path: str | Path | None = None):
        if str(path) == ":memory:":
            raise ValueError("Use a temporary file for multi-connection tests")
        if path is None:
            settings = get_settings()
            if settings.data_backend != "sqlite":
                raise RepositoryError("SQLite is disabled in this environment")
            path = settings.sqlite_path
        self.path = Path(path).resolve()
        self._cursors = Fernet(Fernet.generate_key())
        with self._connection() as db:
            db.executescript("BEGIN IMMEDIATE;\n" + _SCHEMA + "\nCOMMIT;")

    @contextmanager
    def _connection(self) -> Iterator[sqlite3.Connection]:
        try:
            with closing(sqlite3.connect(self.path, isolation_level=None)) as db:
                db.row_factory = sqlite3.Row
                yield db
        except sqlite3.IntegrityError as exc:
            raise WriteConflict("Storage constraint failed") from exc
        except sqlite3.Error as exc:
            raise RepositoryError("SQLite operation failed") from exc

    @contextmanager
    def transaction(self) -> Iterator[_SQLiteTransaction]:
        with self._connection() as db:
            # Acquire the writer lock before reading authorization or version state.
            db.execute("BEGIN IMMEDIATE")
            tx = _SQLiteTransaction(db, self._cursors)
            try:
                yield tx
                if tx.deadline is not None:
                    tx._check_expiry(tx.deadline)
                db.commit()
            except BaseException:
                db.rollback()
                raise

    def due_tasks(self, through: Instant, *, page: Query) -> Batch:
        with self.transaction() as tx:
            return tx.due_tasks(through, page)
