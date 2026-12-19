"""Run as python -m scripts.seed_demo from backend. Local fictional data only."""

from time import time

from app.config import get_settings
from app.core.security import Principal
from app.main import _local_service
from app.services.demo import execute


def main():
    settings = get_settings()
    if settings.app_env != "local" or not settings.demo_enabled or settings.data_backend != "sqlite":
        raise SystemExit("Local SQLite and DEMO_ENABLED=true are required.")
    service = _local_service(settings)
    actor = Principal(service.demo_pair[0], frozenset(), int(time()) + 60)
    active = service.get_current_account(actor).active_demo
    if active:
        print("Active fictional session preserved.")
        return
    from uuid import uuid4
    execute(service, actor, str(uuid4()))
    print("Created a 24-hour fictional session for Rahul and Meera.")


if __name__ == "__main__":
    main()
