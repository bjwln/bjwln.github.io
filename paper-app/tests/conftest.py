from __future__ import annotations

import atexit
import os
import shutil
import sys
import tempfile
from pathlib import Path

import pytest


APP_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP_ROOT))

_import_data = Path(tempfile.gettempdir()) / f"paper-app-import-{os.getpid()}"
_import_data.mkdir(parents=True, exist_ok=True)
atexit.register(shutil.rmtree, _import_data, True)
os.environ.setdefault("PAPER_DATA_DIR", str(_import_data))
os.environ.setdefault("PAPER_SECRET_KEY", "import-only-test-secret")
os.environ.setdefault("PAPER_SESSION_COOKIE_SECURE", "false")

import app as app_module
from core.config import ModelConfig


@pytest.fixture
def model_config() -> ModelConfig:
    return ModelConfig(
        base_url="",
        model="",
        api_key="server-only-test-key",
        temperature=0.1,
        max_tokens=512,
        timeout=10,
    )


@pytest.fixture
def app(tmp_path: Path, model_config: ModelConfig):
    return app_module.create_app(
        {
            "TESTING": True,
            "DATA_DIR": tmp_path,
            "SECRET_KEY": "test-secret",
            "MODEL_CONFIG": model_config,
        },
        env={},
    )


@pytest.fixture
def client(app):
    return app.test_client()
