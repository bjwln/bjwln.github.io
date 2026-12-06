from __future__ import annotations

import io
import json
import sqlite3
from pathlib import Path

import pytest
import requests

import app as app_module
from core.config import ModelConfig
from core.llm import ModelOutputError, chat_json, parse_json_block
from core.user_model_settings import user_model_preference_store


PASSWORD = "student-pass-123"


def create_user(app, username: str) -> dict:
    return app.extensions["paper_users"].create_user(username, PASSWORD, username)


def csrf_token(client) -> str:
    with client.session_transaction() as session:
        return str(session["csrf_token"])


def login(client, username: str = "student01", password: str = PASSWORD):
    client.get("/login")
    return client.post(
        "/login",
        data={
            "username": username,
            "password": password,
            "csrf_token": csrf_token(client),
        },
    )


def auth_headers(client) -> dict[str, str]:
    return {"X-CSRF-Token": csrf_token(client)}


def admin_login(client):
    return login(client, "admin", "123456")


def upload_text(client, filename: str, text: str):
    return client.post(
        "/api/documents",
        data={"files": (io.BytesIO(text.encode("utf-8")), filename)},
        headers=auth_headers(client),
        content_type="multipart/form-data",
    )


def test_unauthenticated_requests_are_blocked(client):
    page = client.get("/")
    assert page.status_code == 302
    assert "/login?next=/" in page.headers["Location"]

    api = client.get("/api/documents")
    assert api.status_code == 401
    assert api.get_json()["error"] == "请先登录"


def test_login_requires_csrf_and_supports_logout(app, client):
    create_user(app, "student01")
    client.get("/login")

    rejected = client.post(
        "/login",
        data={"username": "student01", "password": PASSWORD},
        follow_redirects=False,
    )
    assert rejected.status_code == 303
    assert rejected.headers["Location"].endswith("/login?expired=1")

    expired_page = client.get(rejected.headers["Location"])
    assert expired_page.status_code == 200
    assert "登录页面已过期".encode("utf-8") in expired_page.data

    accepted = login(client)
    assert accepted.status_code == 302
    assert accepted.headers["Location"].endswith("/")

    session = client.get("/api/session")
    assert session.status_code == 200
    assert session.get_json()["username"] == "student01"

    logout = client.post("/logout", data={"csrf_token": csrf_token(client)})
    assert logout.status_code == 302
    assert logout.headers["Location"].endswith("/login")
    assert client.get("/api/session").status_code == 401


def test_disabled_user_cannot_login(app, client):
    create_user(app, "student01")
    app.extensions["paper_users"].set_active("student01", False)

    response = login(client)
    assert response.status_code == 401
    assert "账号已停用".encode("utf-8") in response.data


def test_document_workspaces_are_isolated(app, client):
    user_a = create_user(app, "student01")
    user_b = create_user(app, "student02")
    assert login(client, "student01").status_code == 302
    upload_a = upload_text(client, "alpha.txt", "Alpha paper. Unique marker alpha.")
    assert upload_a.status_code == 200
    document_a = upload_a.get_json()["documents"][0]["document_id"]

    client_b = app.test_client()
    assert login(client_b, "student02").status_code == 302
    upload_b = upload_text(client_b, "beta.txt", "Beta paper. Unique marker beta.")
    assert upload_b.status_code == 200
    document_b = upload_b.get_json()["documents"][0]["document_id"]

    list_a = client.get("/api/documents").get_json()["documents"]
    list_b = client_b.get("/api/documents").get_json()["documents"]
    assert [item["document_id"] for item in list_a] == [document_a]
    assert [item["document_id"] for item in list_b] == [document_b]

    assert (
        client.delete(
            f"/api/documents/{document_b}",
            headers=auth_headers(client),
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/summarize",
            json={"document_ids": [document_b]},
            headers=auth_headers(client),
        ).get_json()["results"][0]["error"]
        == "未找到文献"
    )
    assert (
        client.post(
            "/api/rag",
            json={"question": "beta", "document_ids": [document_b]},
            headers=auth_headers(client),
        ).status_code
        == 400
    )

    data_dir = Path(app.config["DATA_DIR"])
    uploads_a = list((data_dir / "users" / str(user_a["id"]) / "uploads").iterdir())
    uploads_b = list((data_dir / "users" / str(user_b["id"]) / "uploads").iterdir())
    assert len(uploads_a) == 1
    assert len(uploads_b) == 1
    assert "Alpha" in uploads_a[0].read_text(encoding="utf-8")
    assert "Beta" in uploads_b[0].read_text(encoding="utf-8")


def test_classroom_examples_are_imported_per_user_without_duplicates(app, client):
    user_a = create_user(app, "student01")
    user_b = create_user(app, "student02")
    assert login(client, "student01").status_code == 302

    imported = client.post(
        "/api/documents/examples",
        headers=auth_headers(client),
    )
    assert imported.status_code == 200
    payload = imported.get_json()
    assert len(payload["documents"]) == 2
    assert not payload["skipped"]
    assert not payload["errors"]
    imported_filenames = {
        item["filename"]
        for item in client.get("/api/documents").get_json()["documents"]
    }
    assert imported_filenames == {
        "Remote_Blood_Pressure_Management_RCT.txt",
        "MoodAngels_Psychiatry_Diagnosis.pdf",
    }

    repeated = client.post(
        "/api/documents/examples",
        headers=auth_headers(client),
    )
    assert repeated.status_code == 200
    assert len(repeated.get_json()["skipped"]) == 2
    assert len(client.get("/api/documents").get_json()["documents"]) == 2

    client_b = app.test_client()
    assert login(client_b, "student02").status_code == 302
    assert client_b.get("/api/documents").get_json()["documents"] == []

    data_dir = Path(app.config["DATA_DIR"])
    documents_a = list(
        (data_dir / "users" / str(user_a["id"]) / "documents").glob("*.json")
    )
    documents_b = list(
        (data_dir / "users" / str(user_b["id"]) / "documents").glob("*.json")
    )
    assert len(documents_a) == 2
    assert documents_b == []


def test_export_files_are_isolated(app, client):
    create_user(app, "student01")
    create_user(app, "student02")
    assert login(client, "student01").status_code == 302
    exported = client.post(
        "/api/export",
        json={"name": "alpha", "rows": [{"title": "A private row"}]},
        headers=auth_headers(client),
    )
    assert exported.status_code == 200
    filename = exported.get_json()["filename"]

    client_b = app.test_client()
    assert login(client_b, "student02").status_code == 302
    denied = client_b.get(f"/exports/{filename}")
    assert denied.status_code == 404

    allowed = client.get(f"/exports/{filename}")
    assert allowed.status_code == 200
    assert "A private row" in allowed.get_data(as_text=True)
    assert allowed.headers["Cache-Control"] == "no-store"


def test_model_secret_is_never_returned_to_client(tmp_path: Path):
    secret = "never-return-this-api-key"
    base_url = "http://model.internal/v1"
    secret_app = app_module.create_app(
        {
            "TESTING": True,
            "DATA_DIR": tmp_path,
            "SECRET_KEY": "test-secret",
            "MODEL_CONFIG": ModelConfig(
                base_url=base_url,
                model="test-model",
                api_key=secret,
                temperature=0.1,
                max_tokens=512,
                timeout=10,
            ),
        },
        env={},
    )
    create_user(secret_app, "student01")
    secret_client = secret_app.test_client()
    assert login(secret_client, "student01").status_code == 302

    session_data = secret_client.get("/api/session").get_json()
    assert session_data["model_configured"] is True
    assert session_data["model_name"] == "test-model"
    assert session_data["model_source"] == "preset"

    for path in (
        "/",
        "/api/session",
        "/api/documents",
        "/api/health",
        "/api/model-settings",
    ):
        response = secret_client.get(path)
        assert response.status_code == 200
        assert secret not in response.get_data(as_text=True)
        assert base_url not in response.get_data(as_text=True)
        assert secret not in json.dumps(dict(response.headers), ensure_ascii=False)


def test_legacy_config_migrates_to_single_model(tmp_path: Path):
    data_dir = tmp_path / "migration"
    data_dir.mkdir()
    with sqlite3.connect(data_dir / "system.db") as connection:
        connection.execute(
            """
            CREATE TABLE settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        connection.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?)",
            (
                "model_config",
                json.dumps(
                    {
                        "base_url": "http://legacy.private/v1/",
                        "model": "legacy-model",
                        "api_key": "legacy-secret",
                        "temperature": 0.3,
                        "max_tokens": 1234,
                        "timeout": 90,
                    }
                ),
            ),
        )

    paper_app = app_module.create_app(
        {
            "TESTING": True,
            "DATA_DIR": data_dir,
            "SECRET_KEY": "test-secret",
            "MODEL_CONFIG": ModelConfig(
                base_url="",
                model="",
                api_key="",
                temperature=0.1,
                max_tokens=512,
                timeout=10,
            ),
        },
        env={},
    )

    presets = paper_app.extensions["paper_model_store"].load_presets()
    assert [preset.preset_id for preset in presets] == ["lab"]
    assert [preset.label for preset in presets] == ["legacy-model"]
    assert presets[0].config.base_url == "http://legacy.private/v1"
    assert presets[0].config.model == "legacy-model"
    assert presets[0].config.api_key == "legacy-secret"
    assert presets[0].config.temperature == 0.3
    assert presets[0].config.max_tokens == 1234
    assert presets[0].config.timeout == 90


def test_student_can_only_select_saved_models_and_credentials_stay_private(
    tmp_path: Path,
):
    server_base_url = "http://server.private/v1"
    server_secret = "server-secret-never-return"
    paper_app = app_module.create_app(
        {
            "TESTING": True,
            "DATA_DIR": tmp_path,
            "SECRET_KEY": "test-secret",
            "MODEL_CONFIG": ModelConfig(
                base_url=server_base_url,
                model="server-model",
                api_key=server_secret,
                temperature=0.1,
                max_tokens=512,
                timeout=10,
            ),
        },
        env={},
    )
    create_user(paper_app, "student01")
    paper_client = paper_app.test_client()
    assert login(paper_client, "student01").status_code == 302

    second = paper_app.extensions["paper_model_store"].create_preset(
        ModelConfig(
            base_url="http://glm.private/v1",
            model="glm-model",
            api_key="glm-secret",
            temperature=0.2,
            max_tokens=1024,
            timeout=60,
        ),
        "免费 GLM",
    )
    settings = paper_client.get("/api/model-settings")
    assert settings.status_code == 200
    data = settings.get_json()
    assert data["selected_preset_id"] == "lab"
    assert data["model_source"] == "preset"
    assert data["model_name"] == "server-model"
    assert [preset["id"] for preset in data["presets"]] == [
        "lab",
        second.preset_id,
    ]
    assert "base_url" not in data["presets"][0]
    assert "api_key" not in data
    assert server_base_url not in settings.get_data(as_text=True)
    assert server_secret not in settings.get_data(as_text=True)

    rejected = paper_client.put(
        "/api/model-settings",
        json={
            "preset_id": second.preset_id,
            "base_url": "http://student.private/v1",
            "model": "student-model",
            "api_key": "student-secret",
        },
        headers=auth_headers(paper_client),
    )
    assert rejected.status_code == 400
    assert "不能修改连接信息" in rejected.get_json()["error"]
    current = paper_app.extensions["paper_model_store"].get_preset("lab")
    assert current.config.base_url == server_base_url
    assert current.config.model == "server-model"
    assert current.config.api_key == server_secret

    chosen = paper_client.put(
        "/api/model-settings",
        json={"preset_id": second.preset_id},
        headers=auth_headers(paper_client),
    )
    assert chosen.status_code == 200
    assert chosen.get_json()["selected_preset_id"] == second.preset_id
    assert chosen.get_json()["model_configured"] is True
    assert chosen.get_json()["model_name"] == "glm-model"
    assert server_base_url not in chosen.get_data(as_text=True)
    assert server_secret not in chosen.get_data(as_text=True)
    assert "glm.private" not in chosen.get_data(as_text=True)
    assert "glm-secret" not in chosen.get_data(as_text=True)


def test_model_selection_is_isolated_between_students(tmp_path: Path):
    paper_app = app_module.create_app(
        {
            "TESTING": True,
            "DATA_DIR": tmp_path,
            "SECRET_KEY": "test-secret",
            "MODEL_CONFIG": ModelConfig(
                base_url="http://lab.private/v1",
                model="lab-model",
                api_key="lab-secret",
                temperature=0.1,
                max_tokens=512,
                timeout=10,
            ),
        },
        env={},
    )
    second = paper_app.extensions["paper_model_store"].create_preset(
        ModelConfig(
            base_url="http://glm.private/v1",
            model="glm-model",
            api_key="glm-secret",
            temperature=0.1,
            max_tokens=512,
            timeout=10,
        ),
        "免费 GLM",
    )
    user_a = create_user(paper_app, "student01")
    create_user(paper_app, "student02")

    client_a = paper_app.test_client()
    assert login(client_a, "student01").status_code == 302
    chosen_a = client_a.put(
        "/api/model-settings",
        json={"preset_id": second.preset_id},
        headers=auth_headers(client_a),
    )
    assert chosen_a.status_code == 200
    assert chosen_a.get_json()["selected_preset_id"] == second.preset_id
    assert chosen_a.get_json()["model_name"] == "glm-model"
    assert (tmp_path / "users" / str(user_a["id"]) / "model.db").exists()

    client_b = paper_app.test_client()
    assert login(client_b, "student02").status_code == 302
    settings_b = client_b.get("/api/model-settings").get_json()
    assert settings_b["selected_preset_id"] == "lab"
    assert settings_b["model_name"] == "lab-model"
    assert "glm.private" not in json.dumps(settings_b, ensure_ascii=False)
    assert "glm-secret" not in json.dumps(settings_b, ensure_ascii=False)


def test_model_connection_errors_do_not_expose_default_model_address(
    tmp_path: Path, monkeypatch
):
    base_url = "http://server.private/v1"
    secret = "server-secret"
    paper_app = app_module.create_app(
        {
            "TESTING": True,
            "DATA_DIR": tmp_path,
            "SECRET_KEY": "test-secret",
            "MODEL_CONFIG": ModelConfig(
                base_url=base_url,
                model="server-model",
                api_key=secret,
                temperature=0.1,
                max_tokens=512,
                timeout=10,
            ),
        },
        env={},
    )

    def fail_request(*_args, **_kwargs):
        raise requests.ConnectionError(f"connection failed for {base_url} using {secret}")

    monkeypatch.setattr("core.llm.requests.post", fail_request)
    with paper_app.test_request_context("/"):
        with pytest.raises(RuntimeError) as error:
            chat_json([{"role": "user", "content": "test"}])

    message = str(error.value)
    assert base_url not in message
    assert secret not in message
    assert "网络连接" in message


def test_json_parser_accepts_explanatory_text_and_fenced_json():
    parsed = parse_json_block(
        '下面是结果：\n```json\n{"answer": "ok", "nested": {"value": 1}}\n```\n'
        "以上为结构化结果。"
    )
    assert parsed == {"answer": "ok", "nested": {"value": 1}}

    embedded = parse_json_block(
        '模型说明：已完成分析。\n{"answer": "ok", "items": [1, 2]}\n'
        "如果还有问题请继续提问。"
    )
    assert embedded == {"answer": "ok", "items": [1, 2]}


def test_chat_json_marks_length_finish_reason_as_truncated(
    app, monkeypatch
):
    calls = []

    class FakeResponse:
        def raise_for_status(self):
            return None

        def json(self):
            return {
                "choices": [
                    {
                        "message": {"content": '{"answer": "incomplete"'},
                        "finish_reason": "length",
                    }
                ]
            }

    def fake_post(_url, *, json, headers, timeout):
        calls.append({"json": json, "headers": headers, "timeout": timeout})
        return FakeResponse()

    monkeypatch.setattr("core.llm.requests.post", fake_post)
    monkeypatch.setattr(
        "core.llm.current_model_config",
        lambda: ModelConfig(
            base_url="http://model.private/v1",
            model="test-model",
            api_key="test-key",
            temperature=0.1,
            max_tokens=2200,
            timeout=30,
        ),
    )
    with app.test_request_context("/"):
        with pytest.raises(ModelOutputError) as error:
            chat_json(
                [{"role": "user", "content": "test"}],
                max_tokens=4096,
            )

    assert error.value.truncated is True
    assert error.value.finish_reason == "length"
    assert error.value.max_tokens == 4096
    assert calls[0]["json"]["max_tokens"] == 4096


def test_summary_json_retry_increases_truncated_output_budget(monkeypatch):
    calls = []

    def fake_chat_json(messages, *, max_tokens=None):
        calls.append({"messages": messages, "max_tokens": max_tokens})
        if len(calls) == 1:
            raise ModelOutputError(
                "内容被截断",
                finish_reason="length",
                truncated=True,
                max_tokens=2200,
            )
        return {"key_results": ["结果"]}

    monkeypatch.setattr(app_module, "chat_json", fake_chat_json)
    result = app_module._chat_json_with_retry(
        [{"role": "user", "content": "总结论文"}]
    )

    assert result == {"key_results": ["结果"]}
    assert calls[0]["max_tokens"] is None
    assert calls[1]["max_tokens"] == 4400
    assert "保持内容精简" in calls[1]["messages"][-1]["content"]


def test_security_headers_and_robots(client):
    page = client.get("/login")
    assert page.status_code == 200
    assert "frame-ancestors 'none'" in page.headers["Content-Security-Policy"]
    assert page.headers["X-Frame-Options"] == "DENY"
    assert page.headers["X-Content-Type-Options"] == "nosniff"
    assert page.headers["X-Robots-Tag"] == "noindex, nofollow, noarchive"
    assert page.headers["Cache-Control"] == "no-store"

    robots = client.get("/robots.txt")
    assert robots.status_code == 200
    assert "Disallow: /" in robots.get_data(as_text=True)


def test_user_store_password_reset_and_activation(app):
    user = create_user(app, "student01")
    store = app.extensions["paper_users"]
    assert store.authenticate("student01", PASSWORD)["id"] == user["id"]

    store.set_password("student01", "new-password-456")
    assert store.authenticate("student01", PASSWORD) is None
    assert store.authenticate("student01", "new-password-456")["id"] == user["id"]

    assert store.set_active("student01", False)
    assert store.authenticate("student01", "new-password-456") is None
    assert store.set_active("student01", True)
    assert store.authenticate("student01", "new-password-456")["id"] == user["id"]


def test_management_requires_admin_and_bootstraps_default_admin(app, client):
    admin = app.extensions["paper_users"].authenticate("admin", "123456")
    assert admin["is_admin"] == 1

    denied_page = client.get("/management")
    assert denied_page.status_code == 302
    assert "/login?next=/management" in denied_page.headers["Location"]

    assert admin_login(client).status_code == 302
    page = client.get("/management")
    assert page.status_code == 200
    assert "系统管理" in page.get_data(as_text=True)


def test_management_account_crud_and_student_access_denied(app, client):
    assert admin_login(client).status_code == 302
    created = client.post(
        "/management/api/users",
        json={
            "username": "student01",
            "display_name": "学生一",
            "password": "student-pass-123",
            "is_active": True,
        },
        headers=auth_headers(client),
    )
    assert created.status_code == 201
    assert created.get_json()["user"]["is_admin"] is False

    updated = client.patch(
        "/management/api/users/student01",
        json={"display_name": "学生甲", "is_active": False},
        headers=auth_headers(client),
    )
    assert updated.status_code == 200
    assert updated.get_json()["user"]["display_name"] == "学生甲"
    assert updated.get_json()["user"]["is_active"] is False

    users = client.get("/management/api/users").get_json()["users"]
    assert {user["username"] for user in users} == {"admin", "student01"}

    student_client = app.test_client()
    assert login(student_client).status_code == 401
    app.extensions["paper_users"].set_active("student01", True)
    assert login(student_client).status_code == 302
    assert student_client.get("/management").status_code == 403
    assert (
        student_client.get("/management/api/users").status_code
        == 403
    )

    deleted = client.delete(
        "/management/api/users/student01", headers=auth_headers(client)
    )
    assert deleted.status_code == 200
    assert app.extensions["paper_users"].get_by_username("student01") is None


def test_empty_model_library_rejects_student_selection(app, client):
    create_user(app, "student01")
    assert login(client, "student01").status_code == 302

    settings = client.get("/api/model-settings")
    assert settings.status_code == 200
    assert settings.get_json()["presets"] == []
    assert settings.get_json()["selected_preset_id"] == ""
    assert settings.get_json()["model_configured"] is False

    empty = client.put(
        "/api/model-settings",
        json={"preset_id": ""},
        headers=auth_headers(client),
    )
    assert empty.status_code == 400
    assert "请选择模型预设" in empty.get_json()["error"]

    missing = client.put(
        "/api/model-settings",
        json={"preset_id": "missing-model"},
        headers=auth_headers(client),
    )
    assert missing.status_code == 400
    assert "管理员已添加" in missing.get_json()["error"]


def test_management_model_create_update_delete_is_secret_safe(app, client):
    assert admin_login(client).status_code == 302
    created = client.post(
        "/management/api/models",
        json={
            "label": "实验室模型",
            "base_url": "http://host.docker.internal:8001/v1/",
            "model": "free-paper-model",
            "api_key": "private-model-key",
            "temperature": 0.2,
            "max_tokens": 2400,
            "timeout": 300,
        },
        headers=auth_headers(client),
    )
    assert created.status_code == 201
    created_text = created.get_data(as_text=True)
    preset_id = created.get_json()["preset"]["id"]
    assert preset_id
    assert "private-model-key" not in created_text
    assert created.get_json()["preset"]["has_api_key"] is True

    public = client.get("/management/api/models")
    assert public.status_code == 200
    public_text = public.get_data(as_text=True)
    assert "private-model-key" not in public_text
    assert public.get_json()["presets"][0]["id"] == preset_id
    runtime = app.extensions["paper_model_store"].get_preset(preset_id)
    assert runtime is not None
    assert runtime.config.base_url == "http://host.docker.internal:8001/v1"
    assert runtime.config.model == "free-paper-model"
    assert runtime.config.api_key == "private-model-key"

    updated = client.put(
        f"/management/api/models/{preset_id}",
        json={
            "label": "实验室模型（新）",
            "base_url": "http://host.docker.internal:8001/v2",
            "model": "free-paper-model-v2",
            "api_key": "",
            "temperature": 0.2,
            "max_tokens": 2400,
            "timeout": 300,
        },
        headers=auth_headers(client),
    )
    assert updated.status_code == 200
    updated_text = updated.get_data(as_text=True)
    assert "private-model-key" not in updated_text
    assert updated.get_json()["preset"]["has_api_key"] is True
    runtime = app.extensions["paper_model_store"].get_preset(preset_id)
    assert runtime is not None
    assert runtime.label == "实验室模型（新）"
    assert runtime.config.model == "free-paper-model-v2"
    assert runtime.config.api_key == "private-model-key"

    page = client.get("/management")
    assert page.status_code == 200
    assert "private-model-key" not in page.get_data(as_text=True)

    deleted = client.delete(
        f"/management/api/models/{preset_id}",
        headers=auth_headers(client),
    )
    assert deleted.status_code == 200
    assert deleted.get_json()["presets"] == []
    assert app.extensions["paper_model_store"].get_preset(preset_id) is None


def test_added_models_persist_across_application_restart(tmp_path: Path):
    model_config = ModelConfig("", "", "", 0.1, 512, 10)
    app_settings = {
        "TESTING": True,
        "DATA_DIR": tmp_path,
        "SECRET_KEY": "test-secret",
        "MODEL_CONFIG": model_config,
    }
    first_app = app_module.create_app(app_settings, env={})
    admin_client = first_app.test_client()
    assert admin_login(admin_client).status_code == 302

    created_ids = []
    for label, model, api_key in (
        ("实验室模型", "lab-model", "lab-secret"),
        ("免费 GLM", "glm-model", "glm-secret"),
    ):
        response = admin_client.post(
            "/management/api/models",
            json={
                "label": label,
                "base_url": f"http://{model}.private/v1",
                "model": model,
                "api_key": api_key,
            },
            headers=auth_headers(admin_client),
        )
        assert response.status_code == 201
        created_ids.append(response.get_json()["preset"]["id"])

    restarted_app = app_module.create_app(app_settings, env={})
    presets = restarted_app.extensions["paper_model_store"].load_presets()
    assert [preset.preset_id for preset in presets] == created_ids
    assert [preset.label for preset in presets] == ["实验室模型", "免费 GLM"]
    assert [preset.config.model for preset in presets] == [
        "lab-model",
        "glm-model",
    ]
    assert [preset.config.api_key for preset in presets] == [
        "lab-secret",
        "glm-secret",
    ]


def test_admin_model_updates_reach_only_students_using_that_model(
    tmp_path: Path,
):
    paper_app = app_module.create_app(
        {
            "TESTING": True,
            "DATA_DIR": tmp_path,
            "SECRET_KEY": "test-secret",
            "MODEL_CONFIG": ModelConfig(
                base_url="http://lab.private/v1",
                model="lab-model",
                api_key="lab-secret",
                temperature=0.1,
                max_tokens=512,
                timeout=10,
            ),
        },
        env={},
    )
    create_user(paper_app, "student01")
    create_user(paper_app, "student02")
    admin_client = paper_app.test_client()
    assert admin_login(admin_client).status_code == 302

    created = admin_client.post(
        "/management/api/models",
        json={
            "label": "免费 GLM",
            "base_url": "http://glm.private/v1",
            "model": "glm-v1",
            "api_key": "glm-secret",
        },
        headers=auth_headers(admin_client),
    )
    assert created.status_code == 201
    model_id = created.get_json()["preset"]["id"]
    assert "glm-secret" not in created.get_data(as_text=True)
    assert created.get_json()["preset"]["has_api_key"] is True

    client_a = paper_app.test_client()
    assert login(client_a, "student01").status_code == 302
    selected = client_a.put(
        "/api/model-settings",
        json={"preset_id": model_id},
        headers=auth_headers(client_a),
    )
    assert selected.status_code == 200
    assert selected.get_json()["model_name"] == "glm-v1"

    client_b = paper_app.test_client()
    assert login(client_b, "student02").status_code == 302
    assert client_b.get("/api/model-settings").get_json()["model_name"] == "lab-model"

    updated = admin_client.put(
        f"/management/api/models/{model_id}",
        json={
            "label": "免费 GLM",
            "base_url": "http://glm.private/v2",
            "model": "glm-v2",
            "api_key": "",
        },
        headers=auth_headers(admin_client),
    )
    assert updated.status_code == 200
    assert updated.get_json()["preset"]["has_api_key"] is True
    runtime = paper_app.extensions["paper_model_store"].get_preset(model_id)
    assert runtime is not None
    assert runtime.config.api_key == "glm-secret"

    settings_a = client_a.get("/api/model-settings")
    assert settings_a.get_json()["model_name"] == "glm-v2"
    assert "glm-secret" not in settings_a.get_data(as_text=True)
    assert "glm.private" not in settings_a.get_data(as_text=True)
    settings_b = client_b.get("/api/model-settings")
    assert settings_b.get_json()["model_name"] == "lab-model"

    presets = admin_client.get("/management/api/models")
    assert presets.status_code == 200
    assert [item["id"] for item in presets.get_json()["presets"]] == [
        "lab",
        model_id,
    ]
    assert "glm-secret" not in presets.get_data(as_text=True)
    assert "lab-secret" not in presets.get_data(as_text=True)

    deleted = admin_client.delete(
        f"/management/api/models/{model_id}",
        headers=auth_headers(admin_client),
    )
    assert deleted.status_code == 200
    assert [item["id"] for item in deleted.get_json()["presets"]] == ["lab"]
    fallback_a = client_a.get("/api/model-settings").get_json()
    assert fallback_a["selected_preset_id"] == "lab"
    assert fallback_a["model_name"] == "lab-model"


def test_student_can_create_edit_and_delete_personal_model(tmp_path: Path):
    paper_app = app_module.create_app(
        {
            "TESTING": True,
            "DATA_DIR": tmp_path,
            "SECRET_KEY": "test-secret",
            "MODEL_CONFIG": ModelConfig(
                base_url="http://lab.private/v1",
                model="lab-model",
                api_key="lab-secret",
                temperature=0.1,
                max_tokens=512,
                timeout=10,
            ),
        },
        env={},
    )
    user = create_user(paper_app, "student01")
    client = paper_app.test_client()
    assert login(client, "student01").status_code == 302

    created = client.post(
        "/api/models",
        json={
            "label": "我的 GLM",
            "base_url": "https://glm.example/v1/",
            "model": "glm-personal",
            "api_key": "personal-secret",
            "temperature": 0.3,
            "max_tokens": 1800,
            "timeout": 90,
        },
        headers=auth_headers(client),
    )
    assert created.status_code == 201
    created_text = created.get_data(as_text=True)
    created_data = created.get_json()
    preset_id = created_data["preset"]["id"]
    assert preset_id.startswith("personal-")
    assert created_data["preset"]["has_api_key"] is True
    assert created_data["selected_model_source"] == "personal"
    assert created_data["selected_model_id"] == preset_id
    assert created_data["model_name"] == "glm-personal"
    assert "personal-secret" not in created_text
    assert "glm.example" in created_text

    session = client.get("/api/session").get_json()
    assert session["model_source"] == "personal"
    assert session["model_name"] == "glm-personal"
    with paper_app.app_context():
        stored = user_model_preference_store(
            user["id"]
        ).get_personal_model(preset_id)
    assert stored is not None
    assert stored.config.base_url == "https://glm.example/v1"
    assert stored.config.api_key == "personal-secret"

    updated = client.put(
        f"/api/models/{preset_id}",
        json={
            "label": "我的 GLM 新",
            "base_url": "https://glm.example/v1",
            "model": "glm-personal-v2",
            "api_key": "",
            "temperature": 0.4,
            "max_tokens": 2000,
            "timeout": 100,
        },
        headers=auth_headers(client),
    )
    assert updated.status_code == 200
    assert updated.get_json()["preset"]["has_api_key"] is True
    assert updated.get_json()["model_name"] == "glm-personal-v2"
    assert "personal-secret" not in updated.get_data(as_text=True)
    with paper_app.app_context():
        stored = user_model_preference_store(
            user["id"]
        ).get_personal_model(preset_id)
    assert stored is not None
    assert stored.label == "我的 GLM 新"
    assert stored.config.api_key == "personal-secret"

    cleared = client.put(
        f"/api/models/{preset_id}",
        json={
            "label": "无 Key 模型",
            "base_url": "https://glm.example/v1",
            "model": "glm-personal-v2",
            "api_key": "",
            "clear_api_key": True,
        },
        headers=auth_headers(client),
    )
    assert cleared.status_code == 200
    assert cleared.get_json()["preset"]["has_api_key"] is False
    with paper_app.app_context():
        stored = user_model_preference_store(
            user["id"]
        ).get_personal_model(preset_id)
    assert stored is not None
    assert stored.config.api_key == ""

    deleted = client.delete(
        f"/api/models/{preset_id}",
        headers=auth_headers(client),
    )
    assert deleted.status_code == 200
    deleted_data = deleted.get_json()
    assert deleted_data["personal_models"] == []
    assert deleted_data["selected_model_source"] == "admin"
    assert deleted_data["selected_model_id"] == "lab"
    assert deleted_data["model_name"] == "lab-model"


def test_personal_models_are_isolated_and_admin_models_are_read_only(
    tmp_path: Path,
):
    paper_app = app_module.create_app(
        {
            "TESTING": True,
            "DATA_DIR": tmp_path,
            "SECRET_KEY": "test-secret",
            "MODEL_CONFIG": ModelConfig(
                base_url="http://lab.private/v1",
                model="lab-model",
                api_key="lab-secret",
                temperature=0.1,
                max_tokens=512,
                timeout=10,
            ),
        },
        env={},
    )
    create_user(paper_app, "student01")
    create_user(paper_app, "student02")
    client_a = paper_app.test_client()
    client_b = paper_app.test_client()
    assert login(client_a, "student01").status_code == 302
    assert login(client_b, "student02").status_code == 302

    created = client_a.post(
        "/api/models",
        json={
            "label": "学生一的模型",
            "base_url": "https://student-one.example/v1",
            "model": "student-one-model",
            "api_key": "student-one-secret",
        },
        headers=auth_headers(client_a),
    )
    assert created.status_code == 201
    preset_id = created.get_json()["preset"]["id"]

    models_b = client_b.get("/api/models")
    assert models_b.status_code == 200
    assert models_b.get_json()["personal_models"] == []
    assert "student-one.example" not in models_b.get_data(as_text=True)
    assert "student-one-secret" not in models_b.get_data(as_text=True)

    assert (
        client_b.put(
            f"/api/models/{preset_id}",
            json={
                "label": "被篡改",
                "base_url": "https://attacker.example/v1",
                "model": "attacker-model",
            },
            headers=auth_headers(client_b),
        ).status_code
        == 404
    )
    assert (
        client_b.delete(
            f"/api/models/{preset_id}",
            headers=auth_headers(client_b),
        ).status_code
        == 404
    )
    selected_by_b = client_b.put(
        "/api/model-settings",
        json={"source": "personal", "preset_id": preset_id},
        headers=auth_headers(client_b),
    )
    assert selected_by_b.status_code == 400
    assert "自己的可用模型" in selected_by_b.get_json()["error"]

    settings_a = client_a.get("/api/model-settings").get_json()
    assert settings_a["personal_models"][0]["label"] == "学生一的模型"
    assert (
        client_a.put(
            "/api/models/lab",
            json={
                "label": "篡改管理员模型",
                "base_url": "https://attacker.example/v1",
                "model": "attacker-model",
            },
            headers=auth_headers(client_a),
        ).status_code
        == 404
    )
    assert (
        client_a.delete(
            "/api/models/lab",
            headers=auth_headers(client_a),
        ).status_code
        == 404
    )
    lab = paper_app.extensions["paper_model_store"].get_preset("lab")
    assert lab is not None
    assert lab.config.base_url == "http://lab.private/v1"
    assert lab.config.api_key == "lab-secret"


def test_personal_models_work_without_admin_models_and_reject_invalid_input(
    tmp_path: Path,
):
    paper_app = app_module.create_app(
        {
            "TESTING": True,
            "DATA_DIR": tmp_path,
            "SECRET_KEY": "test-secret",
            "MODEL_CONFIG": ModelConfig("", "", "", 0.1, 512, 10),
        },
        env={},
    )
    create_user(paper_app, "student01")
    client = paper_app.test_client()
    assert login(client, "student01").status_code == 302

    invalid_url = client.post(
        "/api/models",
        json={
            "label": "错误地址",
            "base_url": "not-a-url",
            "model": "some-model",
        },
        headers=auth_headers(client),
    )
    assert invalid_url.status_code == 400
    assert "http 或 https" in invalid_url.get_json()["error"]

    missing_model = client.post(
        "/api/models",
        json={
            "label": "缺少模型",
            "base_url": "https://example.com/v1",
            "model": "",
        },
        headers=auth_headers(client),
    )
    assert missing_model.status_code == 400
    assert "不能为空" in missing_model.get_json()["error"]

    created = client.post(
        "/api/models",
        json={
            "label": "离线可用个人模型",
            "base_url": "https://personal.example/v1",
            "model": "personal-only",
            "temperature": 5,
            "max_tokens": 10,
            "timeout": 1,
        },
        headers=auth_headers(client),
    )
    assert created.status_code == 201
    created_data = created.get_json()
    preset_id = created_data["preset"]["id"]
    assert created_data["presets"] == []
    assert created_data["selected_model_source"] == "personal"
    assert created_data["model_name"] == "personal-only"
    assert created_data["preset"]["temperature"] == 1.0
    assert created_data["preset"]["max_tokens"] == 256
    assert created_data["preset"]["timeout"] == 10

    deleted = client.delete(
        f"/api/models/{preset_id}",
        headers=auth_headers(client),
    )
    assert deleted.status_code == 200
    assert deleted.get_json()["selected_model_source"] == ""
    assert deleted.get_json()["model_configured"] is False
