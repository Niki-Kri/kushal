"""Optional offline adapter tests. Moto intercepts the client before any AWS call."""

from datetime import UTC, datetime, timedelta
from json import loads
from uuid import uuid4

import boto3
import pytest

from app.config import Settings
from app.core.security import Principal
from app import main
from app.jobs import scheduled_checks
from app.jobs.scheduled_checks import run_scheduled_checks
from app.main import _local_service
from app.repositories.base import Query, WriteConflict
from app.repositories.dynamodb import DynamoDBRepository
from app.services import care
from app.services.demo import execute

moto = pytest.importorskip("moto", reason="Install moto[dynamodb] to run offline adapter tests")


@pytest.fixture
def cloud(database_path):
    with moto.mock_aws():
        client = boto3.client("dynamodb", region_name="us-east-1")
        keys = [{"AttributeName": "PK", "KeyType": "HASH"},
                {"AttributeName": "SK", "KeyType": "RANGE"}]
        client.create_table(
            TableName="KushalTest", BillingMode="PAY_PER_REQUEST",
            AttributeDefinitions=[{"AttributeName": name, "AttributeType": "S"}
                                  for name in ("PK", "SK", "duePK", "dueSK")],
            KeySchema=keys, GlobalSecondaryIndexes=[{
                "IndexName": "DueTasks", "Projection": {"ProjectionType": "ALL"},
                "KeySchema": [dict(k, AttributeName="due" + k["AttributeName"]) for k in keys],
            }])
        service = _local_service(Settings(sqlite_path=database_path, demo_enabled=True))
        service.repository = DynamoDBRepository("KushalTest", client=client)
        actors = [Principal(uid, frozenset(), 4102444800) for uid in service.demo_pair]
        yield service, *actors


def test_cloud_workflow(cloud, monkeypatch):
    s, owner, caregiver = cloud
    demo = execute(s, owner, "create")
    assert execute(s, owner, "create") == demo
    sid, fid = demo["session_id"], demo["family_id"]
    assert s.get_current_account(caregiver).active_demo.session_id == sid
    kwargs = dict(session_id=sid, expected_revision=1)
    result = execute(s, caregiver, "run", scenario="winter_routine_deviation", **kwargs)
    assert len(result["evidence"]) == 4
    alert, = s.list_alerts(owner, fid, Query())["items"]
    assert len(alert["reasons"]) == 3
    assert execute(s, owner, "reset", **kwargs)["revision"] == 2
    assert execute(s, owner, "reset", **kwargs)["revision"] == 2
    assert not s.list_alerts(owner, fid, Query())["items"]
    future = datetime.now(UTC) + timedelta(hours=2)
    monkeypatch.setattr(care, "_now", lambda: future)
    assert run_scheduled_checks(s).marked_unconfirmed == 1
    assert run_scheduled_checks(s).marked_unconfirmed == 0


def test_stale_snapshot(cloud):
    s, owner, _ = cloud
    execute(s, owner, "create")
    with pytest.raises(WriteConflict):
        with s.repository.transaction() as tx:
            row, = tx.memberships(owner.subject, page=Query()).records
            with s.repository.transaction() as other:
                other.put(row.key, row.data | {"active": False}, expected_token=row.token)
            tx.put(row.key, row.data, expected_token=row.token)
    assert not s.get_current_account(owner).memberships


def test_lambda_entrypoints(cloud, monkeypatch):
    settings = Settings(
        app_env="aws", data_backend="dynamodb", dynamodb_table="KushalTest",
        allowed_origins=("https://example.org",), cognito_issuer="https://example.org/pool",
        cognito_client_id="client", demo_enabled=True,
        demo_owner_sub=str(uuid4()), demo_caregiver_sub=str(uuid4()),
    )
    monkeypatch.setenv("AWS_DEFAULT_REGION", "us-east-1")
    monkeypatch.setattr(main, "get_settings", lambda: settings)
    monkeypatch.setattr(scheduled_checks, "get_settings", lambda: settings)
    monkeypatch.setattr(main.app.state, "care_service", None, raising=False)
    main._adapter.cache_clear()
    try:
        event = dict(version="2.0", headers={"host": "example.org"}, rawQueryString="",
                     requestContext={"http": {"method": "GET", "path": "/api/v1/health",
                                              "sourceIp": "127.0.0.1"}})
        response = main.lambda_handler(event, None)
        assert response["statusCode"] == 200 and loads(response["body"]) == {"status": "ready"}
        s = main.app.state.care_service
        owner = Principal(settings.demo_owner_sub, frozenset(), 4102444800)
        assert s.account("fictional-rahul") is None
        execute(s, owner, "start")
        future = datetime.now(UTC) + timedelta(hours=2)
        monkeypatch.setattr(care, "_now", lambda: future)
        tick = {"source": "aws.events", "detail-type": "Scheduled Event", "detail": {}}
        assert scheduled_checks.lambda_handler(tick, None)["marked_unconfirmed"] == 1
        assert scheduled_checks.lambda_handler(tick, None)["marked_unconfirmed"] == 0
        assert len(s.get_current_account(owner).memberships) == 1
    finally:
        main._adapter.cache_clear()
