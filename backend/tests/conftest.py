"""Never exercise the developer's working database or contact AWS in unit tests."""

from tempfile import NamedTemporaryFile

import pytest


@pytest.fixture
def database_path():
    with NamedTemporaryFile(dir=".", suffix=".sqlite3", delete_on_close=False) as db:
        db.close()
        yield db.name
