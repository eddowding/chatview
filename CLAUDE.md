# ChatView

WhatsApp analytics dashboard. Local-only, read-only.

## Odin Context

`Odin/Projects/chatview.md`

## Running

```bash
python chatview.py /path/to/msgstore.db
# Opens http://127.0.0.1:8090
```

## Architecture

- `chatview.py` — FastAPI backend + CLI entry point, all API routes
- `static/index.html` — Single-page app shell
- `static/style.css` — agentsview-inspired theme (green accent, GitHub-dark)
- `static/app.js` — Vanilla JS: fetch, Chart.js charts, SVG heatmap, chat browser

## Key Notes

- DB opened read-only via SQLite URI mode (`?mode=ro`)
- FTS uses `message_ftsv2` (FTS4 table in msgstore.db)
- No `PRAGMA journal_mode = WAL` — fails on read-only connection
- Top chats rendered as DOM ranked list (not Chart.js) for performance
