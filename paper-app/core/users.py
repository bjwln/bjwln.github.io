from __future__ import annotations

import argparse
import getpass
import os
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from werkzeug.security import check_password_hash, generate_password_hash


USERNAME_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{2,39}")
MIN_PASSWORD_LENGTH = 8


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class UserStore:
    def __init__(self, database_path: Path):
        self.database_path = database_path
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        self.initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.database_path, timeout=10)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA busy_timeout = 10000")
        connection.execute("PRAGMA foreign_keys = ON")
        return connection

    def initialize(self) -> None:
        with self._connect() as connection:
            connection.execute("PRAGMA journal_mode = WAL")
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT NOT NULL UNIQUE,
                    display_name TEXT NOT NULL,
                    password_hash TEXT NOT NULL,
                    is_active INTEGER NOT NULL DEFAULT 1,
                    is_admin INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            columns = {
                str(row["name"])
                for row in connection.execute("PRAGMA table_info(users)").fetchall()
            }
            if "is_admin" not in columns:
                connection.execute(
                    "ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0"
                )

    @staticmethod
    def normalize_username(username: str) -> str:
        normalized = str(username or "").strip().lower()
        if not USERNAME_PATTERN.fullmatch(normalized):
            raise ValueError(
                "用户名需为 3-40 位，只能包含字母、数字、点、下划线或短横线"
            )
        return normalized

    @staticmethod
    def validate_password(password: str) -> None:
        if len(str(password or "")) < MIN_PASSWORD_LENGTH:
            raise ValueError(f"密码至少需要 {MIN_PASSWORD_LENGTH} 个字符")

    def create_user(
        self,
        username: str,
        password: str,
        display_name: str | None = None,
        *,
        is_admin: bool = False,
        enforce_password_policy: bool = True,
    ) -> dict[str, Any]:
        normalized = self.normalize_username(username)
        if enforce_password_policy:
            self.validate_password(password)
        elif not str(password or ""):
            raise ValueError("密码不能为空")
        name = str(display_name or username).strip() or normalized
        now = _utc_now()
        try:
            with self._connect() as connection:
                cursor = connection.execute(
                    """
                    INSERT INTO users
                        (username, display_name, password_hash, is_active, is_admin,
                         created_at, updated_at)
                    VALUES (?, ?, ?, 1, ?, ?, ?)
                    """,
                    (
                        normalized,
                        name,
                        generate_password_hash(password),
                        int(is_admin),
                        now,
                        now,
                    ),
                )
                user_id = int(cursor.lastrowid)
        except sqlite3.IntegrityError as exc:
            raise ValueError(f"用户名 {normalized} 已存在") from exc
        return self.get_by_id(user_id) or {}

    def get_by_id(self, user_id: Any) -> dict[str, Any] | None:
        try:
            parsed_id = int(user_id)
        except (TypeError, ValueError):
            return None
        with self._connect() as connection:
            row = connection.execute(
                "SELECT * FROM users WHERE id = ?", (parsed_id,)
            ).fetchone()
        return dict(row) if row else None

    def get_by_username(self, username: str) -> dict[str, Any] | None:
        try:
            normalized = self.normalize_username(username)
        except ValueError:
            return None
        with self._connect() as connection:
            row = connection.execute(
                "SELECT * FROM users WHERE username = ?", (normalized,)
            ).fetchone()
        return dict(row) if row else None

    def authenticate(self, username: str, password: str) -> dict[str, Any] | None:
        user = self.get_by_username(username)
        if not user or not user["is_active"]:
            return None
        if not check_password_hash(user["password_hash"], str(password or "")):
            return None
        return user

    def set_password(self, username: str, password: str) -> bool:
        self.validate_password(password)
        normalized = self.normalize_username(username)
        with self._connect() as connection:
            cursor = connection.execute(
                "UPDATE users SET password_hash = ?, updated_at = ? WHERE username = ?",
                (generate_password_hash(password), _utc_now(), normalized),
            )
        return cursor.rowcount > 0

    def set_active(self, username: str, active: bool) -> bool:
        normalized = self.normalize_username(username)
        with self._connect() as connection:
            cursor = connection.execute(
                "UPDATE users SET is_active = ?, updated_at = ? WHERE username = ?",
                (1 if active else 0, _utc_now(), normalized),
            )
        return cursor.rowcount > 0

    def set_display_name(self, username: str, display_name: str) -> bool:
        normalized = self.normalize_username(username)
        name = str(display_name or "").strip()
        if not name:
            raise ValueError("显示名不能为空")
        with self._connect() as connection:
            cursor = connection.execute(
                "UPDATE users SET display_name = ?, updated_at = ? WHERE username = ?",
                (name, _utc_now(), normalized),
            )
        return cursor.rowcount > 0

    def delete_user(self, username: str) -> bool:
        normalized = self.normalize_username(username)
        with self._connect() as connection:
            cursor = connection.execute(
                "DELETE FROM users WHERE username = ?", (normalized,)
            )
        return cursor.rowcount > 0

    def ensure_admin(
        self, username: str, password: str, display_name: str
    ) -> dict[str, Any]:
        existing = self.get_by_username(username)
        if existing:
            if not existing["is_admin"]:
                with self._connect() as connection:
                    connection.execute(
                        """
                        UPDATE users
                        SET is_admin = 1, is_active = 1, updated_at = ?
                        WHERE id = ?
                        """,
                        (_utc_now(), existing["id"]),
                    )
                existing = self.get_by_username(username) or existing
            return existing
        return self.create_user(
            username,
            password,
            display_name or "系统管理员",
            is_admin=True,
            enforce_password_policy=False,
        )

    def list_users(self) -> list[dict[str, Any]]:
        with self._connect() as connection:
            rows = connection.execute(
                """
                SELECT id, username, display_name, is_active, is_admin,
                       created_at, updated_at
                FROM users
                ORDER BY username
                """
            ).fetchall()
        return [dict(row) for row in rows]


def _prompt_new_password() -> str:
    password = getpass.getpass("新密码：")
    confirmation = getpass.getpass("再次输入新密码：")
    if password != confirmation:
        raise ValueError("两次输入的密码不一致")
    return password


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="论文分析工作台教师账号管理"
    )
    parser.add_argument(
        "--data-dir",
        default=os.environ.get("PAPER_DATA_DIR", "data"),
        help="数据目录，默认读取 PAPER_DATA_DIR 或 ./data",
    )
    commands = parser.add_subparsers(dest="command", required=True)

    create = commands.add_parser("create", help="创建学生账号")
    create.add_argument("username")
    create.add_argument("--display-name", default="")

    reset = commands.add_parser("reset-password", help="重置学生密码")
    reset.add_argument("username")

    enable = commands.add_parser("enable", help="启用学生账号")
    enable.add_argument("username")

    disable = commands.add_parser("disable", help="停用学生账号")
    disable.add_argument("username")

    commands.add_parser("list", help="列出账号")
    return parser


def run_cli(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    store = UserStore(Path(args.data_dir).expanduser() / "users.db")
    try:
        if args.command == "create":
            user = store.create_user(
                args.username,
                _prompt_new_password(),
                args.display_name or None,
            )
            print(
                f"已创建账号 {user['username']}（ID {user['id']}，"
                f"显示名 {user['display_name']}）"
            )
        elif args.command == "reset-password":
            if not store.set_password(args.username, _prompt_new_password()):
                raise ValueError(f"账号 {args.username} 不存在")
            print(f"已重置账号 {args.username} 的密码")
        elif args.command in {"enable", "disable"}:
            active = args.command == "enable"
            if not store.set_active(args.username, active):
                raise ValueError(f"账号 {args.username} 不存在")
            print(f"已{'启用' if active else '停用'}账号 {args.username}")
        elif args.command == "list":
            users = store.list_users()
            if not users:
                print("暂无账号")
                return 0
            print(f"{'ID':<6} {'用户名':<24} {'状态':<8} 显示名")
            for user in users:
                status = "启用" if user["is_active"] else "停用"
                print(
                    f"{user['id']:<6} {user['username']:<24} "
                    f"{status:<8} {user['display_name']}"
                )
    except ValueError as exc:
        print(f"错误：{exc}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(run_cli())
