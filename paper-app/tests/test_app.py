from __future__ import annotations

import io
import json
from pathlib import Path

import pytest

import app as app_module
from core.config import ModelConfig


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
    assert page.headers["Location"].endswith("/login")

    api = client.get("/api/documents")
    assert api.status_code == 401
    assert api.get_json()["error"] == "请先登录"


def test_login_requires_csrf_and_supports_logout(app, client):
    create_user(app, "student01")
    client.get("/login")

    rejected = client.post(
        "/login",
        data={"username": "student01", "password": PASSWORD},
    )
    assert rejected.status_code == 400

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
    secret_app = app_module.create_app(
        {
            "TESTING": True,
            "DATA_DIR": tmp_path,
            "SECRET_KEY": "test-secret",
            "MODEL_CONFIG": ModelConfig(
                base_url="http://model.internal/v1",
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

    for path in ("/", "/api/session", "/api/documents", "/api/health"):
        response = secret_client.get(path)
        assert response.status_code == 200
        assert secret not in response.get_data(as_text=True)
        assert secret not in json.dumps(dict(response.headers), ensure_ascii=False)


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
