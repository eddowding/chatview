# ChatView

A local web dashboard for exploring your WhatsApp message history. Your data never leaves your machine.

![Python](https://img.shields.io/badge/python-3.9+-blue)
![License](https://img.shields.io/badge/license-MIT-green)

## Features

- **Overview Dashboard** — Total messages, activity heatmap, message volume timeline, top conversations, message type breakdown
- **Chat Browser** — Browse all conversations with full message history, WhatsApp-style bubbles, infinite scroll
- **Full-Text Search** — Instant search across all messages using SQLite FTS
- **Network Analysis** — Dormant strong ties, communication balance (sent vs received ratio)
- **Dark Mode** — Toggle between light and dark themes
- **Fast** — Reads directly from SQLite, handles 1M+ messages without breaking a sweat

## Quick Start

```bash
git clone https://github.com/eddowding/chatview.git
cd chatview
pip install -r requirements.txt
python chatview.py /path/to/msgstore.db
```

Opens `http://127.0.0.1:8090` in your browser.

## Getting Your WhatsApp Data

ChatView reads from a decrypted WhatsApp `msgstore.db` file. To get yours:

1. **Android:** Use [WhatsApp-Key-DB-Extractor](https://github.com/YuvrajRaghuvanshiS/WhatsApp-Key-DB-Extractor) or extract from a local backup
2. **Decrypt:** Use [wa-crypt-tools](https://github.com/ElDavoo/wa-crypt-tools) to decrypt the encrypted database

ChatView only reads the database — it never modifies it.

## CLI Options

```
python chatview.py <database> [options]

Arguments:
  database              Path to decrypted msgstore.db

Options:
  --port PORT           Port to serve on (default: 8090)
  --host HOST           Host to bind to (default: 127.0.0.1)
  --no-browser          Don't open browser automatically
```

## Privacy

- **100% local** — No data is sent anywhere. The server runs on localhost only.
- **Read-only** — The database is opened in read-only mode. Your messages are never modified.
- **No telemetry** — No analytics, no tracking, no external requests (except Chart.js and Inter font from CDN).

## Tech Stack

- **Backend:** Python, FastAPI, SQLite
- **Frontend:** Vanilla HTML/CSS/JS, Chart.js
- **No build step** — Just Python and a browser

## Inspiration

Dashboard design inspired by [agentsview](https://github.com/wesm/agentsview) by Wes McKinney — compact stats strip, section layout, and green heatmap aesthetic.

## License

MIT
