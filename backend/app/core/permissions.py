"""Kushal v1 authorization policy for trusted, current server-side records.

Load the records again inside the write transaction and on every replay. Never
construct policy state from a request body or cache a decision across requests.
"""

from dataclasses import dataclass
from enum import Enum
from time import time

from pydantic import field_validator

from ..schemas import (
    APIModel, Consent, Membership, Permission, ResourceId, SharingLimit, Subject,
)
from .exceptions import APIError, ErrorCode
from .security import Principal


# C03: eligibility is only a ceiling. Explicit grants are always required.
_READ = frozenset({
    "profile.read", "routine.read", "task.read", "observation.read",
    "environment.read", "insight.read", "timeline.read", "alert.read",
    "assistant.use",
})
_FOLLOW_UP = frozenset({
    "alert.acknowledge", "alert.assign", "alert.resolve", "alert.dismiss",
})
_CARE = frozenset({
    "task.complete", "task.skip", "observation.create", "environment.create",
})
_OWN = _READ | _FOLLOW_UP | _CARE | {"profile.update", "routine.manage"}
_ELIGIBLE = {
    "admin": _READ,
    "parent": _OWN,
    "self": _OWN,
    "caregiver": _READ | _FOLLOW_UP | _CARE,
    "remote_member": _READ | _FOLLOW_UP,
}
_DELEGATED = {"admin": "profile.update", "caregiver": "routine.manage"}
_REQUIRES_READ = {
    "routine.manage": "routine.read",
    "task.complete": "task.read",
    "task.skip": "task.read",
    "observation.create": "observation.read",
    "environment.create": "environment.read",
    **{action: "alert.read" for action in _FOLLOW_UP},
}


class _Assignment(Enum):
    UNKNOWN = "unknown"


type Assignment = Subject | None | _Assignment


class ProfilePolicy(APIModel):
    """Private profile state, never a request or response model.

    linked_user_id and guardians are verified relationships. Withheld rights
    survive ordinary grant edits, role changes and consent renewal until R02.
    All collections must be loaded explicitly, including empty collections.
    """

    family_id: ResourceId
    profile_id: ResourceId
    consent_status: Consent
    linked_user_id: Subject | None
    guardians: list[Subject]
    sharing_limits: list[SharingLimit]
    withheld: dict[Subject, list[Permission]]
    delegations: dict[Subject, list[Permission]]

    @field_validator("sharing_limits")
    @classmethod
    def unique_targets(cls, limits: list[SharingLimit]) -> list[SharingLimit]:
        if len({limit.user_id for limit in limits}) != len(limits):
            raise ValueError("Duplicate sharing target")
        return limits


def require_membership(
    principal: Principal, family_id: ResourceId, member: Membership | None
) -> Membership:
    """Conceal absent, revoked, foreign and unrelated membership records."""
    if principal.expires_at <= time():
        raise APIError(ErrorCode.AUTHENTICATION_REQUIRED)
    if (
        member is None
        or not member.active
        or member.user_id != principal.subject
        or member.family_id != family_id
    ):
        raise APIError(ErrorCode.RESOURCE_NOT_FOUND)
    return member


def require_admin(
    principal: Principal, family_id: ResourceId, member: Membership | None
) -> None:
    """Management gate only. Services must also check targets and ownership."""
    if require_membership(principal, family_id, member).role != "admin":
        raise APIError(ErrorCode.PERMISSION_DENIED)


@dataclass(frozen=True, slots=True, repr=False)
class ProfileAccess:
    """One actor and one selected profile. IDs come from the requested path."""

    principal: Principal
    family_id: ResourceId
    profile_id: ResourceId
    membership: Membership
    profile: ProfilePolicy

    def _check_scope(self) -> None:
        require_membership(self.principal, self.family_id, self.membership)
        if self.profile.family_id != self.family_id or self.profile.profile_id != self.profile_id:
            raise APIError(ErrorCode.RESOURCE_NOT_FOUND)

    def require_resource(self, family_id: ResourceId, profile_id: ResourceId) -> None:
        """Check nested record ownership using the stored IDs before disclosure."""
        self._check_scope()
        if (family_id, profile_id) != (self.family_id, self.profile_id):
            raise APIError(ErrorCode.RESOURCE_NOT_FOUND)

    def require_consent_manager(self) -> None:
        """Separate management-only authority, even when consent is revoked."""
        self._check_scope()
        actor = self.principal.subject
        if self.profile.linked_user_id != actor and actor not in self.profile.guardians:
            raise APIError(ErrorCode.PERMISSION_DENIED)

    def _granted(self) -> set[Permission]:
        self._check_scope()
        profile = self.profile
        actor = self.principal.subject
        role = self.membership.role
        if profile.consent_status != "granted":
            return set()
        if role == "parent" and actor not in profile.guardians:
            return set()
        if role == "self" and profile.linked_user_id != actor:
            return set()

        grant = next(
            (g for g in self.membership.profile_grants if g.profile_id == self.profile_id),
            None,
        )
        if grant is None:
            return set()
        eligible = set(_ELIGIBLE.get(role, ()))
        delegated = _DELEGATED.get(role)
        if delegated and delegated in profile.delegations.get(actor, ()):
            eligible.add(delegated)
        allowed = set(grant.permissions).intersection(eligible)
        for limit in profile.sharing_limits:
            if limit.user_id == actor:
                allowed.intersection_update(limit.permissions)
        allowed.difference_update(profile.withheld.get(actor, ()))
        return allowed

    def effective_permissions(self) -> frozenset[Permission]:
        """Profile-level capabilities before assignment and lifecycle checks."""
        granted = self._granted()
        return frozenset(
            action for action in granted
            if action not in _REQUIRES_READ or _REQUIRES_READ[action] in granted
        )

    def require_routine_deactivation(self) -> None:
        """The 204 deactivation operation returns no routine (R03)."""
        if "routine.manage" not in self._granted():
            raise APIError(ErrorCode.PERMISSION_DENIED)

    def allows(
        self, permission: Permission, *, assigned_user_id: Assignment = _Assignment.UNKNOWN
    ) -> bool:
        """Pass the stored assignment, including explicit None for unassigned tasks."""
        if permission not in self.effective_permissions():
            return False
        if permission == "alert.resolve":
            return assigned_user_id == self.principal.subject
        if permission in ("task.complete", "task.skip"):
            return assigned_user_id is None or assigned_user_id == self.principal.subject
        return True

    def require(
        self, permission: Permission, *, assigned_user_id: Assignment = _Assignment.UNKNOWN
    ) -> None:
        if not self.allows(permission, assigned_user_id=assigned_user_id):
            raise APIError(ErrorCode.PERMISSION_DENIED)

    def require_sharing_replacement(
        self, proposed: list[SharingLimit], *, targets: list[Membership]
    ) -> None:
        """C02: a full replacement cannot silently remove or widen a limit."""
        self.require_consent_manager()
        replacements = {item.user_id: set(item.permissions) for item in proposed}
        if len(replacements) != len(proposed):
            raise APIError(ErrorCode.VALIDATION_ERROR)
        family_members = {m.user_id for m in targets if m.family_id == self.family_id}
        if not replacements.keys() <= family_members:
            raise APIError(ErrorCode.RESOURCE_NOT_FOUND)
        for current in self.profile.sharing_limits:
            new = replacements.get(current.user_id)
            if not (new if new is not None else _OWN).issubset(current.permissions):
                raise APIError(ErrorCode.PERMISSION_DENIED)
