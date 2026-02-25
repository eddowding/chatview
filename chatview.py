#!/usr/bin/env python3
"""ChatView — WhatsApp Analytics Dashboard.

A local web dashboard for exploring your WhatsApp message history.
Reads directly from a decrypted msgstore.db (no data leaves your machine).

Usage:
    python chatview.py /path/to/msgstore.db [--port 8090]
"""

import argparse
import sqlite3
import sys
import webbrowser
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, Query
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

# ---------------------------------------------------------------------------
# Globals
# ---------------------------------------------------------------------------
DB_PATH: str = ""
STATIC_DIR = Path(__file__).parent / "static"

# Message type labels (WhatsApp internal codes)
MESSAGE_TYPE_LABELS = {
    0: "text",
    1: "image",
    2: "audio",
    3: "video",
    4: "contact",
    5: "location",
    7: "system",
    9: "document",
    10: "missed_call",
    11: "waiting",
    13: "gif",
    15: "deleted",
    16: "live_location",
    20: "sticker",
    27: "product",
    64: "poll",
    66: "reaction",
    81: "pinned",
    90: "event",
    99: "template",
}


def get_db() -> sqlite3.Connection:
    """Open a read-only connection to the msgstore database."""
    conn = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA query_only = ON")
    conn.execute("PRAGMA cache_size = -64000")  # 64 MB cache
    return conn


# ---------------------------------------------------------------------------
# App
# ---------------------------------------------------------------------------
@asynccontextmanager
async def lifespan(app: FastAPI):
    """Validate database on startup."""
    if not Path(DB_PATH).exists():
        print(f"Error: database not found at {DB_PATH}", file=sys.stderr)
        sys.exit(1)
    # Quick connectivity check
    conn = get_db()
    count = conn.execute("SELECT COUNT(*) FROM message").fetchone()[0]
    chats = conn.execute("SELECT COUNT(*) FROM chat").fetchone()[0]
    conn.close()
    print(f"  Database: {DB_PATH}")
    print(f"  Messages: {count:,}")
    print(f"  Chats:    {chats:,}")
    print()
    yield


app = FastAPI(title="ChatView", lifespan=lifespan)


# ---------------------------------------------------------------------------
# API Routes
# ---------------------------------------------------------------------------

@app.get("/api/summary")
def api_summary():
    """Aggregate stats for the overview page."""
    conn = get_db()
    try:
        total_msgs = conn.execute("SELECT COUNT(*) FROM message WHERE message_type != 7").fetchone()[0]
        total_chats = conn.execute("SELECT COUNT(*) FROM chat").fetchone()[0]

        # Groups vs 1:1
        groups = conn.execute(
            "SELECT COUNT(*) FROM chat c JOIN jid j ON c.jid_row_id = j._id WHERE j.server = 'g.us'"
        ).fetchone()[0]
        individual = total_chats - groups

        # Date range
        row = conn.execute(
            "SELECT MIN(timestamp), MAX(timestamp) FROM message WHERE timestamp > 0"
        ).fetchone()
        min_ts, max_ts = row[0], row[1]
        min_date = datetime.fromtimestamp(min_ts / 1000, tz=timezone.utc).strftime("%Y-%m-%d")
        max_date = datetime.fromtimestamp(max_ts / 1000, tz=timezone.utc).strftime("%Y-%m-%d")

        # Days spanned
        days = (max_ts - min_ts) / 1000 / 86400
        avg_per_day = round(total_msgs / max(days, 1), 1)

        # Sent vs received
        sent = conn.execute("SELECT COUNT(*) FROM message WHERE from_me = 1 AND message_type != 7").fetchone()[0]
        received = total_msgs - sent

        return {
            "total_messages": total_msgs,
            "total_chats": total_chats,
            "groups": groups,
            "individual": individual,
            "date_range": {"start": min_date, "end": max_date},
            "avg_messages_per_day": avg_per_day,
            "sent": sent,
            "received": received,
        }
    finally:
        conn.close()


@app.get("/api/activity/heatmap")
def api_heatmap():
    """Daily message counts for the activity heatmap (last 365 days)."""
    conn = get_db()
    try:
        rows = conn.execute("""
            SELECT DATE(timestamp / 1000, 'unixepoch') AS day, COUNT(*) AS count
            FROM message
            WHERE timestamp > 0 AND message_type != 7
            GROUP BY day
            ORDER BY day
        """).fetchall()
        return [{"date": r["day"], "count": r["count"]} for r in rows]
    finally:
        conn.close()


@app.get("/api/activity/hour-of-week")
def api_hour_of_week():
    """7x24 grid: message density by day-of-week and hour."""
    conn = get_db()
    try:
        rows = conn.execute("""
            SELECT
                CAST(STRFTIME('%w', timestamp / 1000, 'unixepoch') AS INTEGER) AS dow,
                CAST(STRFTIME('%H', timestamp / 1000, 'unixepoch') AS INTEGER) AS hour,
                COUNT(*) AS count
            FROM message
            WHERE timestamp > 0 AND message_type != 7
            GROUP BY dow, hour
        """).fetchall()
        return [{"dow": r["dow"], "hour": r["hour"], "count": r["count"]} for r in rows]
    finally:
        conn.close()


@app.get("/api/chats")
def api_chats(
    search: Optional[str] = Query(None, description="Filter chats by name/number"),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
):
    """Paginated chat list with message counts."""
    conn = get_db()
    try:
        base = """
            FROM chat c
            JOIN jid j ON c.jid_row_id = j._id
            LEFT JOIN (
                SELECT chat_row_id, COUNT(*) AS msg_count,
                       MAX(timestamp) AS last_ts
                FROM message WHERE message_type != 7
                GROUP BY chat_row_id
            ) m ON m.chat_row_id = c._id
        """
        where = "WHERE 1=1"
        params: list = []

        if search:
            where += " AND (c.subject LIKE ? OR j.raw_string LIKE ? OR j.user LIKE ?)"
            pat = f"%{search}%"
            params.extend([pat, pat, pat])

        # Total count for pagination
        total = conn.execute(f"SELECT COUNT(*) {base} {where}", params).fetchone()[0]

        rows = conn.execute(f"""
            SELECT c._id AS id, c.subject, j.raw_string AS jid, j.server,
                   COALESCE(m.msg_count, 0) AS message_count,
                   m.last_ts AS last_message_ts
            {base} {where}
            ORDER BY m.last_ts DESC NULLS LAST
            LIMIT ? OFFSET ?
        """, params + [limit, offset]).fetchall()

        chats = []
        for r in rows:
            name = r["subject"] or r["jid"] or "Unknown"
            is_group = r["server"] == "g.us"
            last_ts = None
            if r["last_message_ts"] and r["last_message_ts"] > 0:
                last_ts = datetime.fromtimestamp(
                    r["last_message_ts"] / 1000, tz=timezone.utc
                ).isoformat()
            chats.append({
                "id": r["id"],
                "name": name,
                "jid": r["jid"],
                "is_group": is_group,
                "message_count": r["message_count"],
                "last_message_at": last_ts,
            })

        return {"total": total, "chats": chats}
    finally:
        conn.close()


@app.get("/api/chats/{chat_id}/messages")
def api_chat_messages(
    chat_id: int,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    before_id: Optional[int] = Query(None, description="Load messages before this ID (for infinite scroll)"),
):
    """Paginated messages for a specific chat."""
    conn = get_db()
    try:
        where = "WHERE m.chat_row_id = ? AND m.message_type != 7"
        params: list = [chat_id]

        if before_id is not None:
            where += " AND m._id < ?"
            params.append(before_id)

        total = conn.execute(
            f"SELECT COUNT(*) FROM message m {where}", params
        ).fetchone()[0]

        rows = conn.execute(f"""
            SELECT m._id AS id, m.from_me, m.timestamp, m.message_type,
                   m.text_data, j.raw_string AS sender_jid
            FROM message m
            LEFT JOIN jid j ON m.sender_jid_row_id = j._id
            {where}
            ORDER BY m.timestamp DESC, m._id DESC
            LIMIT ? OFFSET ?
        """, params + [limit, offset]).fetchall()

        messages = []
        for r in rows:
            ts = None
            if r["timestamp"] and r["timestamp"] > 0:
                ts = datetime.fromtimestamp(
                    r["timestamp"] / 1000, tz=timezone.utc
                ).isoformat()
            messages.append({
                "id": r["id"],
                "from_me": bool(r["from_me"]),
                "timestamp": ts,
                "type": MESSAGE_TYPE_LABELS.get(r["message_type"], f"type_{r['message_type']}"),
                "type_code": r["message_type"],
                "text": r["text_data"],
                "sender_jid": r["sender_jid"],
            })

        # Reverse so oldest is first (natural reading order)
        messages.reverse()

        return {"total": total, "messages": messages}
    finally:
        conn.close()


@app.get("/api/top-chats")
def api_top_chats(limit: int = Query(20, ge=1, le=100)):
    """Top N chats by message count."""
    conn = get_db()
    try:
        rows = conn.execute("""
            SELECT c._id AS id, c.subject, j.raw_string AS jid, j.server,
                   COUNT(m._id) AS message_count
            FROM chat c
            JOIN jid j ON c.jid_row_id = j._id
            JOIN message m ON m.chat_row_id = c._id AND m.message_type != 7
            GROUP BY c._id
            ORDER BY message_count DESC
            LIMIT ?
        """, [limit]).fetchall()

        return [{
            "id": r["id"],
            "name": r["subject"] or r["jid"] or "Unknown",
            "is_group": r["server"] == "g.us",
            "message_count": r["message_count"],
        } for r in rows]
    finally:
        conn.close()


@app.get("/api/message-types")
def api_message_types():
    """Message count by type."""
    conn = get_db()
    try:
        rows = conn.execute("""
            SELECT message_type, COUNT(*) AS count
            FROM message
            WHERE message_type != 7
            GROUP BY message_type
            ORDER BY count DESC
        """).fetchall()
        return [{
            "type": MESSAGE_TYPE_LABELS.get(r["message_type"], f"type_{r['message_type']}"),
            "type_code": r["message_type"],
            "count": r["count"],
        } for r in rows]
    finally:
        conn.close()


@app.get("/api/timeline")
def api_timeline():
    """Monthly message volume for the timeline chart."""
    conn = get_db()
    try:
        rows = conn.execute("""
            SELECT STRFTIME('%Y-%m', timestamp / 1000, 'unixepoch') AS month,
                   COUNT(*) AS count,
                   SUM(CASE WHEN from_me = 1 THEN 1 ELSE 0 END) AS sent,
                   SUM(CASE WHEN from_me = 0 THEN 1 ELSE 0 END) AS received
            FROM message
            WHERE timestamp > 0 AND message_type != 7
            GROUP BY month
            ORDER BY month
        """).fetchall()
        return [{
            "month": r["month"],
            "count": r["count"],
            "sent": r["sent"],
            "received": r["received"],
        } for r in rows]
    finally:
        conn.close()


@app.get("/api/search")
def api_search(
    q: str = Query(..., min_length=2, description="Search query"),
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    """Full-text search across all messages using FTS5/FTS4."""
    conn = get_db()
    try:
        # FTS4 search — docid maps to message._id
        rows = conn.execute("""
            SELECT m._id AS id, m.chat_row_id, m.from_me, m.timestamp,
                   m.text_data, m.message_type,
                   c.subject AS chat_subject, j.raw_string AS chat_jid
            FROM message_ftsv2 f
            JOIN message m ON f.docid = m._id
            JOIN chat c ON m.chat_row_id = c._id
            JOIN jid j ON c.jid_row_id = j._id
            WHERE f.content MATCH ?
            ORDER BY m.timestamp DESC
            LIMIT ? OFFSET ?
        """, [q, limit, offset]).fetchall()

        results = []
        for r in rows:
            ts = None
            if r["timestamp"] and r["timestamp"] > 0:
                ts = datetime.fromtimestamp(
                    r["timestamp"] / 1000, tz=timezone.utc
                ).isoformat()
            results.append({
                "id": r["id"],
                "chat_id": r["chat_row_id"],
                "chat_name": r["chat_subject"] or r["chat_jid"] or "Unknown",
                "from_me": bool(r["from_me"]),
                "timestamp": ts,
                "text": r["text_data"],
                "type": MESSAGE_TYPE_LABELS.get(r["message_type"], f"type_{r['message_type']}"),
            })

        return {"query": q, "results": results}
    finally:
        conn.close()


@app.get("/api/network/dormant")
def api_network_dormant(
    months: int = Query(6, ge=1, le=36, description="Months of inactivity to count as dormant"),
    min_messages: int = Query(50, ge=10, le=1000, description="Min historical messages to count as strong tie"),
):
    """Dormant strong ties: contacts with high historical volume but no recent messages."""
    conn = get_db()
    try:
        import time
        cutoff_ms = int((time.time() - months * 30.44 * 86400) * 1000)

        rows = conn.execute("""
            SELECT c._id AS id, c.subject, j.raw_string AS jid, j.server,
                   COUNT(m._id) AS total_messages,
                   MAX(m.timestamp) AS last_message_ts,
                   MIN(m.timestamp) AS first_message_ts
            FROM chat c
            JOIN jid j ON c.jid_row_id = j._id
            JOIN message m ON m.chat_row_id = c._id AND m.message_type NOT IN (7)
            WHERE j.server != 'g.us'
            GROUP BY c._id
            HAVING total_messages >= ? AND last_message_ts < ?
            ORDER BY total_messages DESC
            LIMIT 50
        """, [min_messages, cutoff_ms]).fetchall()

        return [{
            "id": r["id"],
            "name": r["subject"] or r["jid"] or "Unknown",
            "total_messages": r["total_messages"],
            "last_message": datetime.fromtimestamp(
                r["last_message_ts"] / 1000, tz=timezone.utc
            ).strftime("%Y-%m-%d") if r["last_message_ts"] else None,
            "first_message": datetime.fromtimestamp(
                r["first_message_ts"] / 1000, tz=timezone.utc
            ).strftime("%Y-%m-%d") if r["first_message_ts"] else None,
            "months_silent": round((time.time() * 1000 - r["last_message_ts"]) / 1000 / 86400 / 30.44, 1)
                if r["last_message_ts"] else None,
        } for r in rows]
    finally:
        conn.close()


@app.get("/api/network/balance")
def api_network_balance(limit: int = Query(30, ge=1, le=100)):
    """Sent vs received ratio per contact (1:1 chats only)."""
    conn = get_db()
    try:
        rows = conn.execute("""
            SELECT c._id AS id, c.subject, j.raw_string AS jid,
                   SUM(CASE WHEN m.from_me = 1 THEN 1 ELSE 0 END) AS sent,
                   SUM(CASE WHEN m.from_me = 0 THEN 1 ELSE 0 END) AS received,
                   COUNT(m._id) AS total
            FROM chat c
            JOIN jid j ON c.jid_row_id = j._id
            JOIN message m ON m.chat_row_id = c._id AND m.message_type NOT IN (7)
            WHERE j.server != 'g.us'
            GROUP BY c._id
            HAVING total >= 20
            ORDER BY total DESC
            LIMIT ?
        """, [limit]).fetchall()

        return [{
            "id": r["id"],
            "name": r["subject"] or r["jid"] or "Unknown",
            "sent": r["sent"],
            "received": r["received"],
            "total": r["total"],
            "ratio": round(r["sent"] / max(r["received"], 1), 2),
        } for r in rows]
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# Static files + SPA fallback
# ---------------------------------------------------------------------------

@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


# ---------------------------------------------------------------------------
# CLI Entry Point
# ---------------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(
        description="ChatView — WhatsApp Analytics Dashboard"
    )
    parser.add_argument("database", help="Path to decrypted msgstore.db")
    parser.add_argument("--port", type=int, default=8090, help="Port to serve on (default: 8090)")
    parser.add_argument("--host", default="127.0.0.1", help="Host to bind to (default: 127.0.0.1)")
    parser.add_argument("--no-browser", action="store_true", help="Don't open browser automatically")
    args = parser.parse_args()

    global DB_PATH
    DB_PATH = str(Path(args.database).resolve())

    if not Path(DB_PATH).exists():
        print(f"Error: file not found: {DB_PATH}", file=sys.stderr)
        sys.exit(1)

    import uvicorn

    print(f"\n  ChatView — WhatsApp Analytics Dashboard")
    print(f"  http://{args.host}:{args.port}\n")

    if not args.no_browser:
        webbrowser.open(f"http://{args.host}:{args.port}")

    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
