import os
import json
import sqlite3
import logging
from datetime import datetime
from typing import Dict, Any, Optional

logger = logging.getLogger("database")

CONFIG_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config")
DB_PATH = os.path.join(CONFIG_DIR, "network_store.db")

def get_db_connection() -> sqlite3.Connection:
    os.makedirs(CONFIG_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=15.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    # Enable WAL mode for high concurrency across tabs & processes
    try:
        conn.execute("PRAGMA journal_mode=WAL")
    except Exception:
        pass
    return conn

def init_db():
    conn = get_db_connection()
    try:
        with conn:
            # 1. Key-Value Application & UI State
            conn.execute("""
                CREATE TABLE IF NOT EXISTS app_state (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
            """)
            
            # 2. Live Scan / Discovery Progress
            conn.execute("""
                CREATE TABLE IF NOT EXISTS scan_progress (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    status TEXT NOT NULL,
                    percent INTEGER NOT NULL DEFAULT 0,
                    stage TEXT,
                    details TEXT,
                    counts_json TEXT,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
            """)
            
            # Seed default scan progress row if not present
            conn.execute("""
                INSERT OR IGNORE INTO scan_progress (id, status, percent, stage, details, counts_json)
                VALUES (1, 'IDLE', 0, 'Ready', 'System idle', '{}')
            """)

            # 3. Activity / Audit Log
            conn.execute("""
                CREATE TABLE IF NOT EXISTS activity_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    event_type TEXT NOT NULL,
                    description TEXT NOT NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
            """)
    finally:
        conn.close()

def get_state(key: str, default: Any = None) -> Any:
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute("SELECT value FROM app_state WHERE key = ?", (key,))
        row = cur.fetchone()
        if row:
            try:
                return json.loads(row["value"])
            except Exception:
                return row["value"]
        return default
    finally:
        conn.close()

def set_state(key: str, value: Any):
    conn = get_db_connection()
    val_str = json.dumps(value) if not isinstance(value, str) else value
    try:
        with conn:
            conn.execute("""
                INSERT INTO app_state (key, value, updated_at)
                VALUES (?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
            """, (key, val_str))
    finally:
        conn.close()

def get_all_state() -> Dict[str, Any]:
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute("SELECT key, value, updated_at FROM app_state")
        rows = cur.fetchall()
        result = {}
        for r in rows:
            k = r["key"]
            try:
                result[k] = json.loads(r["value"])
            except Exception:
                result[k] = r["value"]
        return result
    finally:
        conn.close()

def update_scan_progress(percent: int, stage: str, details: str = "", counts: Optional[Dict[str, Any]] = None, status: str = "SCANNING"):
    conn = get_db_connection()
    counts_str = json.dumps(counts or {})
    try:
        with conn:
            conn.execute("""
                UPDATE scan_progress
                SET status = ?, percent = ?, stage = ?, details = ?, counts_json = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = 1
            """, (status, percent, stage, details, counts_str))
    finally:
        conn.close()

def get_scan_progress() -> Dict[str, Any]:
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute("SELECT status, percent, stage, details, counts_json, updated_at FROM scan_progress WHERE id = 1")
        row = cur.fetchone()
        if row:
            counts = {}
            try:
                counts = json.loads(row["counts_json"]) if row["counts_json"] else {}
            except Exception:
                pass
            return {
                "status": row["status"],
                "percent": row["percent"],
                "stage": row["stage"],
                "details": row["details"],
                "counts": counts,
                "updated_at": row["updated_at"]
            }
        return {"status": "IDLE", "percent": 0, "stage": "Ready", "details": "", "counts": {}}
    finally:
        conn.close()

def log_activity(event_type: str, description: str):
    conn = get_db_connection()
    try:
        with conn:
            conn.execute("INSERT INTO activity_log (event_type, description) VALUES (?, ?)", (event_type, description))
    finally:
        conn.close()

# Initialize DB upon import
init_db()
