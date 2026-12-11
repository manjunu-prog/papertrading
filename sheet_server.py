"""Read-only Google Sheet CSV dashboard server."""

from __future__ import annotations

import csv
import io
import json
import os
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import requests


ROOT = Path(__file__).parent
STATIC = ROOT / "static"
SHEET_ID = os.getenv("GOOGLE_SHEET_ID", "1xhXJwQTpCi2R-dBNr5DuUYl6C7EWuZxMatNtb4pReLg")
SHEET_GID = os.getenv("GOOGLE_SHEET_GID", "791789309")
STOCK_SHEET_ID = os.getenv("STOCK_SHEET_ID", "1ROXlRvAyNuVZvMWGypNkocZauDZadlTN3wA1n-r8Sh4")
STOCK_SHEET_GID = os.getenv("STOCK_SHEET_GID", "679380917")
STOCK_HISTORY_GID = os.getenv("STOCK_HISTORY_GID", "1936301086")
CSV_URL = f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/export?format=csv&gid={SHEET_GID}"
STOCK_CSV_URL = f"https://docs.google.com/spreadsheets/d/{STOCK_SHEET_ID}/export?format=csv&gid={STOCK_SHEET_GID}"
STOCK_HISTORY_URL = f"https://docs.google.com/spreadsheets/d/{STOCK_SHEET_ID}/export?format=csv&gid={STOCK_HISTORY_GID}"


def read_csv(url: str) -> list[dict]:
    response = requests.get(url, timeout=20)
    response.raise_for_status()
    reader = csv.DictReader(io.StringIO(response.text))
    return list(reader)


def read_sheet() -> dict:
    aggregate_rows = read_csv(CSV_URL)
    stock_rows = read_csv(STOCK_CSV_URL)
    stock_history_rows = read_csv(STOCK_HISTORY_URL)
    return {
        "source": {"aggregate": CSV_URL, "stocks": STOCK_CSV_URL},
        "fetched_at": datetime.now().astimezone().isoformat(),
        "aggregate_rows": aggregate_rows[-200:],
        "stock_rows": stock_rows[-100:],
        "stock_history_rows": stock_history_rows[-2500:],
        "latest": aggregate_rows[-1] if aggregate_rows else {},
    }


class Handler(BaseHTTPRequestHandler):
    def send_json(self, payload: dict, status: int = 200) -> None:
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/sheet":
            try:
                self.send_json(read_sheet())
            except Exception as exc:
                self.send_json({"error": str(exc)}, 502)
            return
        target = STATIC / ("sheet_dashboard.html" if parsed.path == "/" else parsed.path.lstrip("/"))
        if target.is_file() and STATIC in target.parents:
            data = target.read_bytes()
            content_type = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}.get(target.suffix, "application/octet-stream")
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        self.send_error(404)

    def log_message(self, format: str, *args) -> None:
        print(f"[{datetime.now().strftime('%H:%M:%S')}] {format % args}")


if __name__ == "__main__":
    port = int(os.getenv("PORT", os.getenv("SHEET_PORT", "8090")))
    host = os.getenv("HOST", "127.0.0.1")
    print(f"Read-only Google Sheet dashboard listening on {host}:{port}")
    ThreadingHTTPServer((host, port), Handler).serve_forever()
