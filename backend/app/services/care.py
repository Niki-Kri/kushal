"""Transactional account, family, membership and profile services for API v1.

Account provisioning is a trusted server dependency. Never populate Account or
ProfileAuthority from request data. Only public projections leave this service.
"""

import json
import logging
from collections.abc import Callable, Iterator
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from time import time
from typing import Never
from uuid import uuid4

from cryptography.fernet import Fernet, InvalidToken
from pydantic import TypeAdapter, ValidationError

from ..core.exceptions import APIError, ErrorCode
from ..core.permissions import ProfileAccess, ProfilePolicy, require_admin, require_membership
from ..core.security import Principal
from ..repositories.base import (
    Document, FamilyScope, Query, Record, RecordKey, Repository, RepositoryError,
    Transaction, WriteConflict,
)
from ..schemas import (
    Consent, DemoSummary, Family, Me, Membership, NonBlank, Permission, Permissions,
    ProfileGrant, ProfileType, ResourceId, SharingLimit, Subject, Timezone, User,
)

_LOG = logging.getLogger(__name__)


@contextmanager
def _restoration_attempt(action: str) -> Iterator[None]:
    """Report negative outcomes outside the rolled-back database transaction."""
    try:
        yield
    except APIError as exc:
        _LOG.warning("restoration action=%s outcome=%s", action, exc.code.name)
        raise


@dataclass(frozen=True, slots=True)
class ProfileAuthority:
    """Verified provisioning decision for this specific creation request."""

    linked_user_id: Subject | None
    guardians: tuple[Subject, ...]
    initial_grants: tuple[Permission, ...]
    consent: Consent


@dataclass(frozen=True, slots=True)
class Account:
    user: User
    can_create_family: bool = False
    can_simulate: bool = False
    can_reset: bool = False
    eligible_families: frozenset[str] = frozenset()
    # Management authority is independent of the administrator's care rights.
    grant_authority: dict[tuple[str, str], frozenset[Permission]] = field(default_factory=dict)


class _Profile(ProfilePolicy):
    display_name: NonBlank
    profile_type: ProfileType
    timezone: Timezone
    contact: NonBlank | None = None


def _utc(value: datetime) -> str:
    return value.isoformat().replace("+00:00", "Z")


def _deny() -> Never:
    raise APIError(ErrorCode.PERMISSION_DENIED)


def _missing() -> Never:
    raise APIError(ErrorCode.RESOURCE_NOT_FOUND)


def _invalid() -> Never:
    raise APIError(ErrorCode.VALIDATION_ERROR)


def _fields(body: Document, allowed: set[str], required: tuple[str, ...] = ()) -> None:
    if not isinstance(body, dict) or not body or not set(required) <= body.keys() <= allowed:
        _invalid()


def _key(scope: FamilyScope, kind: str, rid: str, profile_id=None) -> RecordKey:
    return RecordKey(scope=scope, kind=kind, record_id=rid, profile_id=profile_id)


def _get(tx: Transaction, key: RecordKey) -> Record:
    record = tx.get(key)
    if record is None:
        _missing()
    return record


def _rows(fetch, *args, **kwargs) -> Iterator[Record]:
    cursor = None
    while True:
        batch = fetch(*args, page=Query(limit=100, cursor=cursor), **kwargs)
        yield from batch.records
        cursor = batch.next_cursor
        if cursor is None:
            return


def _grants(member: Membership) -> dict[str, set[Permission]]:
    return {g.profile_id: set(g.permissions) for g in member.profile_grants}


def _withhold(profile: _Profile, subject: str, rights: set[Permission]) -> None:
    if rights:
        profile.withheld[subject] = sorted(set(profile.withheld.get(subject, [])) | rights)


def _manager(profile: _Profile, actor: str) -> bool:
    return profile.linked_user_id == actor or actor in profile.guardians


def _access(actor: Principal, member: Membership, profile: _Profile) -> ProfileAccess:
    return ProfileAccess(actor, member.family_id, profile.profile_id, member, profile)


def _eligible(actor: Principal, member: Membership, profile: _Profile) -> frozenset[Permission]:
    # Evaluate only the target's eligibility under the current transaction's
    # deadline. This projection has no token scopes and never leaves this check.
    subject = Principal(member.user_id, frozenset(), actor.expires_at)
    return _access(subject, member, profile).effective_permissions()


def _audit(tx: Transaction, scope: FamilyScope, actor: Principal, action: str, target: str):
    event = str(uuid4())
    tx.put(_key(scope, "audit", event), {
        "event_id": event, "family_id": scope.family_id, "actor_id": actor.subject,
        "action": action, "target_id": target, "time": _utc(datetime.now(UTC)),
        "result": "success",
    }, expected_token=None)


class CareService:
    """Reuse one instance per backend process. Cursors expire on restart."""

    def __init__(
        self,
        repository: Repository,
        account: Callable[[Subject], Account | None],
        *,
        demo_enabled: bool = False,
        provision_profile: Callable[[Principal, FamilyScope, Document], ProfileAuthority | None] | None = None,
    ):
        self.repository = repository
        self.account = account
        self.demo_enabled = demo_enabled
        self.provision_profile = provision_profile
        self._cursors = Fernet(Fernet.generate_key())

    def _account(self, subject: Subject) -> Account:
        account = self.account(subject)
        if account is None or account.user.user_id != subject:
            _missing()
        return account

    @contextmanager
    def _transaction(self, actor: Principal) -> Iterator[Transaction]:
        if actor.expires_at <= time():
            raise APIError(ErrorCode.AUTHENTICATION_REQUIRED)
        try:
            with self.repository.transaction() as tx:
                yield tx
                if actor.expires_at <= time():
                    raise APIError(ErrorCode.AUTHENTICATION_REQUIRED)
        except ValidationError:
            raise APIError(ErrorCode.VALIDATION_ERROR) from None
        except WriteConflict:
            raise APIError(ErrorCode.CONFLICT) from None
        except RepositoryError:
            raise APIError(ErrorCode.SERVICE_UNAVAILABLE) from None

    def _memberships(self, tx: Transaction, actor: Principal):
        for row in _rows(tx.memberships, actor.subject):
            scope = row.key.scope
            member = require_membership(actor, scope.family_id, Membership.model_validate(row.data))
            session = None
            if scope.demo:
                if not self.demo_enabled:
                    continue
                session = _get(tx, _key(scope, "demo_session", scope.demo.session_id)).data
                if actor.subject not in session["permitted_participants"]:
                    continue
            yield scope, member, session

    @contextmanager
    def _family(self, actor, family_id, *, write=False, revision=None, admin=False):
        with self._transaction(actor) as tx:
            for scope, member, session in self._memberships(tx, actor):
                if scope.family_id == family_id:
                    break
            else:
                _missing()
            if admin:
                require_admin(actor, family_id, member)
            if write and scope.demo:
                if revision is None:
                    raise APIError(ErrorCode.DEMO_REVISION_REQUIRED)
                if type(revision) is not int or revision < 1:
                    _invalid()
                if revision != scope.demo.revision:
                    raise APIError(ErrorCode.STALE_DEMO_REVISION)
            family = _get(tx, _key(scope, "family", family_id))
            yield tx, scope, member, family

    def _page(self, actor, scope, kind, query, visible, *, demo_scopes=None):
        # Paginate *after* filtering. Bind the opaque continuation to the last
        # visible ID, caller, operation, family, revision and page size.
        binding = [actor.subject, scope.model_dump() if scope else demo_scopes, kind, query.limit]
        after = None
        if query.cursor:
            try:
                previous, after = json.loads(self._cursors.decrypt(query.cursor))
            except (ValueError, InvalidToken):
                raise APIError(ErrorCode.INVALID_CURSOR) from None
            if previous != binding:
                raise APIError(ErrorCode.INVALID_CURSOR)
        items, cursor, last = [], None, None
        for rid, item in visible:
            if after is not None and rid <= after:
                continue
            if len(items) == query.limit:
                cursor = self._cursors.encrypt(json.dumps([binding, last]).encode()).decode()
                break
            items.append(item)
            last = rid
        return {"items": items, "next_cursor": cursor}

    def get_current_account(self, actor: Principal) -> Me:
        with self._transaction(actor) as tx:
            account = self._account(actor.subject)
            memberships, active = [], None
            for scope, member, session in self._memberships(tx, actor):
                memberships.append(member)
                if session:
                    active = DemoSummary(
                        family_id=scope.family_id, session_id=scope.demo.session_id,
                        revision=scope.demo.revision, expires_at=session["expires_at"],
                        owner_user_id=session["owner_user_id"],
                        can_simulate=account.can_simulate,
                        can_reset=account.can_reset and session["owner_user_id"] == actor.subject,
                    )
            return Me(user=account.user, memberships=memberships, active_demo=active)

    def list_families(self, actor: Principal, page: Query) -> Document:
        with self._transaction(actor) as tx:
            scopes = [scope for scope, _, _ in self._memberships(tx, actor)]
            visible = (
                (scope.family_id, Family.model_validate(
                    _get(tx, _key(scope, "family", scope.family_id)).data
                ).model_dump())
                for scope in scopes
            )
            return self._page(
                actor, None, "families", page, visible,
                demo_scopes=[scope.model_dump() for scope in scopes if scope.demo],
            )

    def get_family(self, actor: Principal, family_id: ResourceId) -> Family:
        with self._family(actor, family_id) as (_, _, _, row):
            return Family.model_validate(row.data)

    def create_family(self, actor: Principal, body: Document) -> Family:
        with self._transaction(actor) as tx:
            if not self._account(actor.subject).can_create_family:
                _deny()
            _fields(body, {"name", "timezone"}, ("name", "timezone"))
            fid = str(uuid4())
            scope = FamilyScope(family_id=fid)
            family = Family(family_id=fid, owner_user_id=actor.subject, **body)
            member = Membership(
                family_id=fid, user_id=actor.subject, role="admin", profile_grants=[],
                active=True, joined_at=_utc(datetime.now(UTC)),
            )
            tx.put(_key(scope, "family", fid), family.model_dump(), expected_token=None)
            tx.put(_key(scope, "membership", actor.subject), member.model_dump(), expected_token=None)
            _audit(tx, scope, actor, "createFamily", fid)
            return family

    def update_family(self, actor, family_id, body, *, revision=None) -> Family:
        with self._family(actor, family_id, write=True, admin=True, revision=revision) as ctx:
            tx, scope, _, row = ctx
            _fields(body, {"name", "timezone"})
            family = Family.model_validate(row.data | body)
            tx.put(row.key, family.model_dump(), expected_token=row.token)
            _audit(tx, scope, actor, "updateFamily", family_id)
            return family

    def list_memberships(self, actor, family_id, page: Query) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            if member.role != "admin":
                return self._page(actor, scope, "members", page, [(actor.subject, member.model_dump())])
            visible = (
                (row.key.record_id, Membership.model_validate(row.data).model_dump())
                for row in _rows(tx.list_records, scope, "membership")
            )
            result = self._page(actor, scope, "members", page, visible)
            authority = self._account(actor.subject).grant_authority
            if any(fid == family_id and rights for (fid, _), rights in authority.items()):
                targets = {m["user_id"] for m in result["items"]}
                result["pending_restorations"] = [
                    item for item in self._pending(tx, scope)
                    if item["user_id"] in targets and set(item["permissions"]) <=
                    authority.get((family_id, item["profile_id"]), frozenset())
                ]
            return result

    def create_membership(self, actor, family_id, body, *, revision=None) -> Membership:
        _fields(body, {"user_id", "role", "profile_grants"}, ("user_id", "role", "profile_grants"))
        if not isinstance(body["user_id"], str) or not body["user_id"].strip():
            _invalid()
        return self._change_member(actor, family_id, body["user_id"], body, revision, "createMembership")

    def update_membership(self, actor, family_id, user_id, body, *, revision=None) -> Membership:
        audit = _restoration_attempt("apply") if "apply_restoration" in body else nullcontext()
        with audit:
            return self._change_member(actor, family_id, user_id, body, revision, "updateMembership")

    def revoke_membership(self, actor, family_id, user_id, *, revision=None) -> None:
        self._change_member(actor, family_id, user_id, {}, revision, "revokeMembership")

    def _change_member(self, actor, fid, uid, body, revision, action):
        with self._family(actor, fid, write=True, admin=True, revision=revision) as ctx:
            tx, scope, _, family = ctx
            key = _key(scope, "membership", uid)
            row = tx.get(key)
            old = Membership.model_validate(row.data) if row else None
            if action == "createMembership":
                if scope.demo:
                    # The server provisions exactly two participants at creation.
                    _deny()
                if fid not in self._account(uid).eligible_families:
                    _missing()
                if old and old.active:
                    raise APIError(ErrorCode.CONFLICT)
                new = Membership(family_id=fid, active=True, joined_at=_utc(datetime.now(UTC)), **body)
            elif not old or not old.active:
                _missing()
            elif action == "revokeMembership":
                new = old.model_copy(update={"active": False, "profile_grants": []})
            elif "apply_restoration" in body:
                _fields(body, {"apply_restoration"})
                return self._apply(tx, scope, actor, row, old, body["apply_restoration"])
            else:
                _fields(body, {"role", "profile_grants"})
                new = Membership.model_validate(old.model_dump() | body)

            if uid == actor.subject and new != old:
                _deny()
            if uid == family.data["owner_user_id"] and (
                not old or not new.active or new.role != old.role
            ):
                _deny()
            # Changing this member cannot remove the last admin: a distinct
            # active administrator is required for every role change/revocation.
            before, after = _grants(old) if old else {}, _grants(new)
            rights = self._account(actor.subject).grant_authority
            for pid in before.keys() | after.keys():
                previous, requested = before.get(pid, set()), after.get(pid, set())
                if previous == requested and old and old.role == new.role:
                    continue
                record = _get(tx, _key(scope, "profile", pid, pid))
                profile = _Profile.model_validate(record.data)
                added = requested - previous
                if added or (old and old.role != new.role and requested):
                    if not requested <= rights.get((fid, pid), frozenset()):
                        _deny()
                    if not requested <= _eligible(actor, new, profile):
                        _deny()
                _withhold(profile, uid, previous - requested)
                tx.put(record.key, profile.model_dump(), expected_token=record.token)
            tx.put(key, new.model_dump(), expected_token=row.token if row else None)
            self._invalidate(tx, scope)
            _audit(tx, scope, actor, action, uid)
            return new

    def _view(self, tx, scope, actor, member, profile, *, detail=False):
        access = _access(actor, member, profile)
        permissions = access.effective_permissions()
        manager = detail and _manager(profile, actor.subject)
        result = {"profile_id": profile.profile_id, "consent_status": profile.consent_status}
        if manager:
            access.require_consent_manager()
            result["sharing_limits"] = [limit.model_dump() for limit in profile.sharing_limits]
            result["pending_restorations"] = list(self._pending(tx, scope, profile.profile_id))
        if "profile.read" not in permissions:
            return result if manager else None
        result.update(
            family_id=scope.family_id, display_name=profile.display_name,
            profile_type=profile.profile_type, timezone=profile.timezone,
            permitted_context=sorted(permissions),
            linked_user_id=profile.linked_user_id if manager else None,
        )
        if manager and profile.contact is not None:
            result["contact"] = profile.contact
        return result

    def list_profiles(self, actor, family_id, page: Query) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            def visible():
                for row in _rows(tx.list_records, scope, "profile"):
                    profile = _Profile.model_validate(row.data)
                    view = self._view(tx, scope, actor, member, profile)
                    if view is not None:
                        yield profile.profile_id, view

            return self._page(actor, scope, "profiles", page, visible())

    def get_profile(self, actor, family_id, profile_id) -> Document:
        with self._family(actor, family_id) as (tx, scope, member, _):
            row = _get(tx, _key(scope, "profile", profile_id, profile_id))
            profile = _Profile.model_validate(row.data)
            result = self._view(tx, scope, actor, member, profile, detail=True)
            if result is None:
                _missing()
            return result

    def create_profile(self, actor, family_id, body, *, revision=None) -> Document:
        with self._family(actor, family_id, write=True, revision=revision) as ctx:
            tx, scope, member, _ = ctx
            required = ("display_name", "profile_type", "timezone")
            _fields(body, {*required, "contact"}, required)
            if "contact" in body and body["contact"] is None:
                _invalid()
            if member.role not in ("parent", "self", "admin") or not self.provision_profile:
                _deny()
            authority = self.provision_profile(actor, scope, body.copy())
            if authority is None:
                _deny()
            pid = str(uuid4())
            profile = _Profile(
                family_id=family_id, profile_id=pid, **body,
                consent_status=authority.consent, linked_user_id=authority.linked_user_id,
                guardians=list(authority.guardians), sharing_limits=[], withheld={}, delegations={},
            )
            grant = ProfileGrant(profile_id=pid, permissions=list(authority.initial_grants))
            member.profile_grants.append(grant)
            result = self._view(tx, scope, actor, member, profile)
            if result is None or set(grant.permissions) != set(result["permitted_context"]):
                _deny()
            own = _get(tx, _key(scope, "membership", actor.subject))
            tx.put(own.key, member.model_dump(), expected_token=own.token)
            tx.put(_key(scope, "profile", pid, pid), profile.model_dump(), expected_token=None)
            _audit(tx, scope, actor, "createProfile", pid)
            return result

    def update_profile(self, actor, family_id, profile_id, body, *, revision=None) -> None:
        audit = (
            _restoration_attempt("authorize_or_withdraw")
            if "restoration_authorization" in body else nullcontext()
        )
        with audit, self._family(actor, family_id, write=True, revision=revision) as ctx:
            tx, scope, member, _ = ctx
            row = _get(tx, _key(scope, "profile", profile_id, profile_id))
            profile = _Profile.model_validate(row.data)
            access = _access(actor, member, profile)
            if "restoration_authorization" in body:
                _fields(body, {"restoration_authorization"})
                access.require_consent_manager()
                self._authorize(tx, scope, actor, profile, body["restoration_authorization"])
                return
            if "consent_status" in body or "sharing_limits" in body:
                _fields(body, {"consent_status", "sharing_limits"})
                access.require_consent_manager()
                updated = _Profile.model_validate(row.data | body)
                self._restrict(tx, scope, access, updated)
            else:
                _fields(body, {"display_name", "timezone", "contact"})
                access.require("profile.update")
                updated = _Profile.model_validate(row.data | body)
            tx.put(row.key, updated.model_dump(), expected_token=row.token)
            self._invalidate(tx, scope, profile_id)
            _audit(tx, scope, actor, "updateProfile", profile_id)

    def remove_profile(self, actor, family_id, profile_id, *, revision=None) -> None:
        with self._family(actor, family_id, write=True, revision=revision) as ctx:
            tx, scope, member, _ = ctx
            row = _get(tx, _key(scope, "profile", profile_id, profile_id))
            _access(actor, member, _Profile.model_validate(row.data)).require_consent_manager()
            # No verified safe-removal workflow yet. Never orphan care records.
            _deny()

    def _restrict(self, tx, scope, access, updated):
        old = access.profile
        allowed = {"pending": {"granted", "revoked"}, "granted": {"revoked"}, "revoked": {"pending"}}
        if updated.consent_status != old.consent_status:
            if updated.consent_status not in allowed[old.consent_status]:
                _deny()
        members = [
            Membership.model_validate(row.data)
            for row in _rows(tx.list_records, scope, "membership")
        ]
        access.require_sharing_replacement(updated.sharing_limits, targets=members)
        limits = {limit.user_id: set(limit.permissions) for limit in updated.sharing_limits}
        for member in members:
            uid = member.user_id
            granted = _grants(member).get(updated.profile_id, set())
            if updated.consent_status != "granted":
                _withhold(updated, uid, granted)
            if uid in limits:
                _withhold(updated, uid, granted - limits[uid])

    # R02 approvals are separate private records. A state change invalidates
    # only affected approvals, including changes later reversed by another edit.
    def _binding(self, tx, scope, profile, target, approver):
        manager = _get(tx, _key(scope, "membership", approver))
        if (
            not target.active or not manager.data["active"]
            or not _manager(profile, approver) or profile.consent_status != "granted"
        ):
            _deny()
        uid = target.user_id
        return {
            "generation": target.joined_at, "role": target.role,
            "approver_generation": manager.data["joined_at"],
            "approver_role": manager.data["role"],
            "grants": sorted(_grants(target).get(profile.profile_id, set())),
            "withheld": sorted(profile.withheld.get(uid, [])),
            "delegated": sorted(profile.delegations.get(uid, [])),
            "limit": next((sorted(l.permissions) for l in profile.sharing_limits if l.user_id == uid), None),
            "linked": profile.linked_user_id == approver,
            "guardian": approver in profile.guardians,
        }

    def _valid(self, tx, row):
        data, scope = row.data, row.key.scope
        if data["state"] != "pending" or datetime.fromisoformat(data["expires_at"]) <= datetime.now(UTC):
            return False
        pid = row.key.profile_id
        try:
            profile = _Profile.model_validate(_get(tx, _key(scope, "profile", pid, pid)).data)
            target = Membership.model_validate(_get(tx, _key(scope, "membership", data["user_id"])).data)
            return data["binding"] == self._binding(tx, scope, profile, target, data["approver"])
        except APIError:
            return False

    def _approvals(self, tx, scope, pid=None):
        return _rows(tx.list_records, scope, "restoration", profile_id=pid)

    def _pending(self, tx, scope, pid=None):
        fields = ("authorization_id", "family_id", "profile_id", "user_id",
                  "permissions", "issued_at", "expires_at")
        for row in self._approvals(tx, scope, pid):
            if self._valid(tx, row):
                yield {name: row.data[name] for name in fields}

    def _invalidate(self, tx, scope, pid=None):
        for row in self._approvals(tx, scope, pid):
            if row.data["state"] == "pending" and not self._valid(tx, row):
                tx.put(row.key, row.data | {"state": "invalid"}, expected_token=row.token)

    def _authorize(self, tx, scope, actor, profile, request):
        if not isinstance(request, dict):
            _invalid()
        pid = profile.profile_id
        if "withdraw" in request:
            if request.keys() != {"withdraw", "authorization_id"} or request["withdraw"] is not True:
                _invalid()
            aid = TypeAdapter(ResourceId).validate_python(request["authorization_id"])
            row = _get(tx, _key(scope, "restoration", aid, pid))
            if not self._valid(tx, row):
                raise APIError(ErrorCode.CONFLICT)
            tx.put(row.key, row.data | {"state": "withdrawn"}, expected_token=row.token)
            _audit(tx, scope, actor, "withdrawRestoration", aid)
            return
        if request.keys() != {"user_id", "permissions"}:
            _invalid()
        uid = TypeAdapter(Subject).validate_python(request["user_id"])
        permissions = TypeAdapter(Permissions).validate_python(request["permissions"], strict=True)
        if not permissions:
            _invalid()
        target = Membership.model_validate(_get(tx, _key(scope, "membership", uid)).data)
        binding = self._binding(tx, scope, profile, target, actor.subject)
        if not set(permissions) <= set(binding["withheld"]):
            _deny()
        for row in self._approvals(tx, scope, pid):
            if row.data["user_id"] == uid and row.data["state"] == "pending":
                tx.put(row.key, row.data | {"state": "replaced"}, expected_token=row.token)
        now = datetime.now(UTC)
        expires = now + timedelta(days=1)
        if scope.demo:
            session = _get(tx, _key(scope, "demo_session", scope.demo.session_id))
            expires = min(expires, datetime.fromisoformat(session.data["expires_at"]))
        aid = str(uuid4())
        tx.put(_key(scope, "restoration", aid, pid), {
            "authorization_id": aid, "family_id": scope.family_id, "profile_id": pid,
            "user_id": uid, "permissions": permissions, "issued_at": _utc(now),
            "expires_at": _utc(expires), "binding": binding, "approver": actor.subject,
            "state": "pending",
        }, expected_token=None)
        _audit(tx, scope, actor, "authorizeRestoration", aid)

    def _apply(self, tx, scope, actor, membership_row, target, request):
        if not isinstance(request, dict) or request.keys() != {"authorization_id"}:
            _invalid()
        aid = TypeAdapter(ResourceId).validate_python(request["authorization_id"])
        row = next((r for r in self._approvals(tx, scope) if r.key.record_id == aid), None)
        if not row or row.data["user_id"] != target.user_id:
            _missing()
        pid = row.key.profile_id
        permissions = set(row.data["permissions"])
        rights = self._account(actor.subject).grant_authority.get((scope.family_id, pid), frozenset())
        if not permissions <= rights:
            _missing()
        if actor.subject in (target.user_id, row.data["approver"]):
            _deny()
        if not self._valid(tx, row):
            raise APIError(ErrorCode.CONFLICT)
        record = _get(tx, _key(scope, "profile", pid, pid))
        profile = _Profile.model_validate(record.data)
        uid = target.user_id
        profile.withheld[uid] = sorted(set(profile.withheld[uid]) - permissions)
        for limit in profile.sharing_limits:
            if limit.user_id == uid:
                limit.permissions = sorted(set(limit.permissions) | permissions)
        grants = _grants(target)
        grants.setdefault(pid, set()).update(permissions)
        target.profile_grants = [
            ProfileGrant(profile_id=key, permissions=sorted(values)) for key, values in grants.items()
        ]
        if not permissions <= _eligible(actor, target, profile):
            raise APIError(ErrorCode.CONFLICT)
        tx.put(record.key, profile.model_dump(), expected_token=record.token)
        tx.put(membership_row.key, target.model_dump(), expected_token=membership_row.token)
        tx.put(row.key, row.data | {"state": "consumed"}, expected_token=row.token)
        _audit(tx, scope, actor, "applyRestoration", aid)
        return target
