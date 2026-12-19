"""Small-tenant DynamoDB adapter. No Scan, eventual indexes never authorize.

Each family has a conditional epoch guarding *all* family reads and writes,
including absent records and query results. An atomic membership projection
provides strongly consistent discovery. The sparse due index supplies candidates
only. P0 queries page through one collection before applying the internal cursor.
"""

import hashlib
import json
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import boto3
from boto3.dynamodb.types import TypeDeserializer, TypeSerializer
from botocore.exceptions import BotoCoreError, ClientError
from cryptography.fernet import Fernet, InvalidToken
from pydantic import TypeAdapter

from .base import (
    Batch, Document, Record, RecordKey, Replay, Repository, RepositoryError,
    Transaction, WriteConflict,
)
from .sqlite import _IDS, _TIMES, _stamp, InvalidCursor


def _encode(obj):
    serializer = TypeSerializer()
    return {k: serializer.serialize(v) for k, v in obj.items()}


def _decode(item):
    decoder = TypeDeserializer()
    return {k: decoder.deserialize(v) for k, v in item.items()}


def _digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def _family(scope):
    return "FAMILY#" + scope.family_id


def _prefix(scope, kind):
    return f"{kind}#{scope.demo.revision if scope.demo else 0}#"


def _address(key):
    if key.kind == "demo_session":
        return _family(key.scope), "SESSION"
    return _family(key.scope), _prefix(key.scope, key.kind) + key.record_id


def _record(item):
    return Record(RecordKey.model_validate_json(item["key"]), item["token"], json.loads(item["data"]))


def _now():
    return datetime.now(UTC)


def _ttl(expiry):
    return int(expiry.timestamp()) + 1


def _page(rows, page, binding, order, cursors, reverse=False):
    binding = [binding, page.limit]
    if page.cursor:
        try:
            old, anchor = json.loads(cursors.decrypt(page.cursor))
        except (InvalidToken, ValueError):
            raise InvalidCursor() from None
        if old != binding:
            raise InvalidCursor()
        rows = [r for r in rows if (order(r) < anchor if reverse else order(r) > anchor)]
    rows.sort(key=order, reverse=reverse)
    cursor = None
    if len(rows) > page.limit:
        rows = rows[:page.limit]
        cursor = cursors.encrypt(json.dumps([binding, order(rows[-1])]).encode()).decode()
    return Batch(tuple(rows), cursor)


class _Transaction(Transaction):
    def __init__(self, repository):
        self.repo = repository
        self.cache = {}
        self.pending = {}
        self.epochs = set()
        self.dirty = set()
        self.deadline = None

    def _read(self, address):
        if address in self.pending:
            return self.pending[address]
        if address not in self.cache:
            pk, sk = address
            response = self.repo.client.get_item(TableName=self.repo.table,
                Key=_encode({"PK": pk, "SK": sk}), ConsistentRead=True)
            self.cache[address] = _decode(response["Item"]) if "Item" in response else None
        return self.cache[address]

    def _stage(self, address, fields):
        self._read(address)
        self.pending[address] = None if fields is None else dict(
            fields, PK=address[0], SK=address[1], token=uuid4().hex)

    def _watch(self, pk):
        if pk not in self.epochs:
            self._read((pk, "EPOCH"))
            self.epochs.add(pk)

    def _guard(self, scope):
        pk = _family(scope)
        self._watch(pk)
        session = self._read((pk, "SESSION"))
        if not session and not scope.demo:
            return
        if not session or _record(session).key.scope != scope:
            raise WriteConflict("Inactive revision")
        expiry = datetime.fromisoformat(_record(session).data["expires_at"])
        if expiry <= _now():
            raise WriteConflict("Expired revision")
        self.deadline = min(expiry, self.deadline or expiry)

    def get(self, key):
        self._guard(key.scope)
        item = self._read(_address(key))
        if item:
            row = _record(item)
            if row.key == key:
                return row
        return None

    def _query(self, pk, prefix):
        found = {}
        for item in self.repo.query(pk, prefix):
            address = (pk, item["SK"])
            found[address] = self.cache.setdefault(address, item)
        for address, item in self.pending.items():
            if address[0] == pk and address[1].startswith(prefix):
                found[address] = item
        return [item for item in found.values() if item]

    def memberships(self, subject, *, page):
        rows = []
        for item in self._query("USER#" + _digest(subject), "FAMILY#"):
            key = RecordKey.model_validate_json(item["key"])
            if key.record_id != subject:
                continue
            if key.scope.demo:
                self._watch(_family(key.scope))
                session = self._read((_family(key.scope), "SESSION"))
                if (not session or _record(session).key.scope != key.scope or
                        datetime.fromisoformat(_record(session).data["expires_at"]) <= _now()):
                    continue
            row = self.get(key)
            if row and row.data.get("active") is True:
                rows.append(row)
        return _page(rows, page, ["memberships", subject], lambda r: r.key.scope.family_id,
                     self.repo.cursors)

    def list_records(self, scope, kind, *, page, profile_id=None, start_at=None, end_at=None):
        self._guard(scope)
        start = _stamp(start_at) if start_at else None
        end = _stamp(end_at) if end_at else None
        if start and end and start >= end:
            raise ValueError("Invalid time range")
        prefix = "SESSION" if kind == "demo_session" else _prefix(scope, kind)
        rows = []
        for item in self._query(_family(scope), prefix):
            row = _record(item)
            if row.key.scope != scope or profile_id and row.key.profile_id != profile_id:
                continue
            if start and item["stamp"] < start or end and item["stamp"] >= end:
                continue
            rows.append(row)

        def order(row):
            return [_stamp(row.data[_TIMES[kind]]) if kind in _TIMES else "", row.key.record_id]

        return _page(rows, page, [scope.model_dump(), kind, profile_id, start, end],
                     order, self.repo.cursors, reverse=kind in _TIMES)

    def _session(self, key, data, expected):
        scope = key.scope
        pair = data["permitted_participants"]
        expiry = datetime.fromisoformat(data["expires_at"])
        if (len(pair) != 2 or len(set(pair)) != 2 or data["owner_user_id"] not in pair
                or data["revision"] != scope.demo.revision or expiry <= _now()
                or expiry > _now() + timedelta(days=1)):
            raise WriteConflict("Invalid session")
        pk = _family(scope)
        epoch = self._read((pk, "EPOCH"))
        self.epochs.add(pk)
        if expected is None:
            if epoch or scope.demo.revision != 1:
                raise WriteConflict("Existing scope")
            pair_key = ("PAIR#" + _digest(json.dumps(sorted(pair))), "ACTIVE")
            pair_row = self._read(pair_key)
            if pair_row and datetime.fromisoformat(pair_row["expires"]) > _now():
                raise WriteConflict("Existing pair")
            self._stage(pair_key, {"expires": data["expires_at"], "ttl": _ttl(expiry)})
            session_key = ("DEMO#" + scope.demo.session_id, "OWNER")
            if self._read(session_key):
                raise WriteConflict("Existing session")
            self._stage(session_key, {"family": pk, "ttl": _ttl(expiry + timedelta(days=2))})
        else:
            old = _record(self._read((pk, "SESSION")))
            if (old.key.record_id != key.record_id or old.data["revision"] + 1 != data["revision"]
                    or any(old.data[k] != data[k] for k in
                           ("expires_at", "owner_user_id", "permitted_participants"))):
                raise WriteConflict("Invalid reset")
        self.deadline = min(expiry, self.deadline or expiry)

    def put(self, key, data, *, expected_token):
        data = TypeAdapter(Document).validate_python(data, strict=True)
        scope, kind, rid = key.scope, key.kind, key.record_id
        ids = {"family_id": scope.family_id, _IDS[kind]: rid,
               "session_id": scope.demo.session_id if scope.demo else None,
               "demo_revision": scope.demo.revision if scope.demo else None}
        if key.profile_id:
            ids["profile_id"] = key.profile_id
        if any(data.get(k, v) != v for k, v in ids.items()):
            raise ValueError("Mismatched identifiers")
        address = _address(key)
        self._watch(address[0])
        old = self._read(address)
        if (old and old["token"]) != expected_token:
            raise WriteConflict("Changed record")
        if kind == "demo_session":
            self._session(key, data, expected_token)
        else:
            self._guard(scope)
            if old and _record(old).key != key:
                raise WriteConflict("Scope mismatch")
        stamp = _stamp(data[_TIMES[kind]]) if kind in _TIMES else ""
        fields = dict(key=key.model_dump_json(), data=json.dumps(data, allow_nan=False), stamp=stamp)
        if scope.demo:
            expiry = datetime.fromisoformat(data["expires_at"] if kind == "demo_session" else
                                            _record(self._read((_family(scope), "SESSION"))).data["expires_at"])
            fields["ttl"] = _ttl(expiry + timedelta(days=2 if kind == "demo_session" else 1))
        if kind == "membership":
            self._stage(("USER#" + _digest(rid), _family(scope)),
                        {k: v for k, v in fields.items() if k in ("key", "ttl")})
        if kind == "task" and data["status"] == "pending" and not data.get("superseded"):
            fields.update(duePK="PENDING", dueSK=stamp + "!" + rid + "!" + scope.family_id)
        self._stage(address, fields)
        self.dirty.add(address[0])

    def delete(self, key, *, expected_token):
        old = self.get(key)
        if key.kind == "demo_session" or not old or old.token != expected_token:
            raise WriteConflict("Changed record")
        self._stage(_address(key), None)
        if key.kind == "membership":
            self._stage(("USER#" + _digest(key.record_id), _family(key.scope)), None)
        self.dirty.add(_family(key.scope))

    def _replay(self, key):
        address = ("REPLAY#" + _digest(key.model_dump_json()), "OUTCOME")
        item = self._read(address)
        decision = None
        if item and int(item["ttl"]) > _now().timestamp():
            decision = Replay.model_validate_json(item["data"])
        return address, decision

    def _guard_replay(self, key, decision):
        if key.scope:
            scope = key.scope
            if key.operation == "resetDemoSession" and decision and decision.status:
                demo = scope.demo.model_copy(update={"revision": scope.demo.revision + 1})
                scope = scope.model_copy(update={"demo": demo})
            self._guard(scope)

    def get_replay(self, key):
        _, decision = self._replay(key)
        self._guard_replay(key, decision)
        return decision

    def put_replay(self, key, decision):
        self._guard_replay(key, decision)
        address, old = self._replay(key)
        if old and (old.status or not decision.status or old.fingerprint != decision.fingerprint):
            raise WriteConflict("Existing outcome")
        expires = max(_now() + timedelta(days=1), datetime.fromisoformat(decision.expires_at))
        self._stage(address, {"data": decision.model_dump_json(), "ttl": _ttl(expires)})

    def commit(self):
        for pk in self.dirty:
            session = self._read((pk, "SESSION"))
            self._stage((pk, "EPOCH"), {"ttl": session["ttl"]} if session else {})
        writes = []
        for address in set(self.pending) | {(pk, "EPOCH") for pk in self.epochs}:
            old = self.cache[address]
            args = {"TableName": self.repo.table}
            if old:
                args.update(ConditionExpression="#v = :old", ExpressionAttributeNames={"#v": "token"},
                            ExpressionAttributeValues=_encode({":old": old["token"]}))
            else:
                args["ConditionExpression"] = "attribute_not_exists(PK)"
            if self.pending.get(address):
                args["Item"] = _encode(self.pending[address])
                operation = "Put"
            else:
                args["Key"] = _encode(dict(PK=address[0], SK=address[1]))
                operation = "Delete" if address in self.pending else "ConditionCheck"
            writes.append({operation: args})
        if len(writes) > 100:
            raise RepositoryError("Transaction exceeds the DynamoDB item limit")
        if self.deadline and self.deadline <= _now():
            raise WriteConflict("Expired scope")
        if writes:
            self.repo.client.transact_write_items(TransactItems=writes)


@contextmanager
def _errors():
    try:
        yield
    except ClientError as exc:
        code = exc.response["Error"]["Code"]
        reasons = exc.response.get("CancellationReasons", [])
        if code in ("ConditionalCheckFailedException", "TransactionConflictException") or any(
            r.get("Code") in ("ConditionalCheckFailed", "TransactionConflict") for r in reasons
        ):
            raise WriteConflict("Concurrent transaction") from None
        raise RepositoryError("DynamoDB request failed") from None
    except BotoCoreError:
        raise RepositoryError("DynamoDB unavailable") from None


class DynamoDBRepository(Repository):
    def __init__(self, table, *, client=None):
        self.client = client or boto3.client("dynamodb")
        self.table = table
        self.cursors = Fernet(Fernet.generate_key())

    @contextmanager
    def transaction(self):
        with _errors():
            tx = _Transaction(self)
            yield tx
            tx.commit()

    def query(self, pk, bound, *, due=False):
        params = dict(TableName=self.table, ConsistentRead=not due,
                      ExpressionAttributeValues=_encode({":pk": pk, ":bound": bound}))
        if due:
            params.update(IndexName="DueTasks", KeyConditionExpression="duePK = :pk AND dueSK < :bound")
        else:
            params["KeyConditionExpression"] = "PK = :pk AND begins_with(SK, :bound)"
        while True:
            result = self.client.query(**params)
            yield from map(_decode, result["Items"])
            if not result.get("LastEvaluatedKey"):
                break
            params["ExclusiveStartKey"] = result["LastEvaluatedKey"]

    def due_tasks(self, through, *, page):
        cutoff = _stamp(through)
        rows = []
        with _errors():
            # '!' separates the normalized instant and ID. A double quote sorts
            # after that separator and before a fractional second.
            for item in self.query("PENDING", cutoff + '"', due=True):
                row = _record(item)
                if row.key.scope.demo and int(item["ttl"]) <= _now().timestamp():
                    continue
                rows.append(row)
        return _page(rows, page, ["due", cutoff],
                     lambda r: [_stamp(r.data["due_at"]), r.key.record_id, r.key.scope.family_id],
                     self.cursors)
