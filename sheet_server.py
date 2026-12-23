"""Read-only Google Sheet CSV dashboard server."""

from __future__ import annotations

import csv
import io
import json
import os
import re
from datetime import date, timedelta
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
OPTION_SHEET_ID = os.getenv("OPTION_SHEET_ID", "1G0sMmviymbgWGUzb7dG1yvX1nAyUmqLcmSexKpKrOEE")
OPTION_ANALYSIS_GID = os.getenv("OPTION_ANALYSIS_GID", "166685233")
NIFTY_CHART_SHEET_ID = os.getenv("NIFTY_CHART_SHEET_ID", "1Sah8RcxUTk0iUYDbqFVnILy_DmJd4kBVEVmO_P9p6y8")
NIFTY_LTP_GID = os.getenv("NIFTY_LTP_GID", "850759585")
NIFTY_FVG_GID = os.getenv("NIFTY_FVG_GID", "432328901")
CSV_URL = f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/export?format=csv&gid={SHEET_GID}"
STOCK_CSV_URL = f"https://docs.google.com/spreadsheets/d/{STOCK_SHEET_ID}/export?format=csv&gid={STOCK_SHEET_GID}"
STOCK_HISTORY_URL = f"https://docs.google.com/spreadsheets/d/{STOCK_SHEET_ID}/export?format=csv&gid={STOCK_HISTORY_GID}"
OPTION_ANALYSIS_URL = f"https://docs.google.com/spreadsheets/d/{OPTION_SHEET_ID}/export?format=csv&gid={OPTION_ANALYSIS_GID}"
NIFTY_LTP_URL = f"https://docs.google.com/spreadsheets/d/{NIFTY_CHART_SHEET_ID}/export?format=csv&gid={NIFTY_LTP_GID}"
NIFTY_FVG_URL = f"https://docs.google.com/spreadsheets/d/{NIFTY_CHART_SHEET_ID}/export?format=csv&gid={NIFTY_FVG_GID}"
TAB_RE = re.compile(r'items\.push\(\{name: "([^"]+)",.*?gid: "([0-9-]+)"', re.S)
_tab_cache: dict[tuple[str, str], tuple[datetime, str, str]] = {}


def read_csv(url: str) -> list[dict]:
    response = requests.get(url, timeout=20)
    response.raise_for_status()
    reader = csv.DictReader(io.StringIO(response.text))
    return list(reader)


def read_option_analysis(url: str) -> list[dict]:
    """Read the analysis tab, whose title/update rows precede its header."""
    response = requests.get(url, timeout=20)
    response.raise_for_status()
    rows = list(csv.reader(io.StringIO(response.text)))
    header_index = next((i for i, row in enumerate(rows) if row and row[0].strip() == "Index"), None)
    if header_index is None:
        return []
    headers = rows[header_index]
    return [dict(zip(headers, row)) for row in rows[header_index + 1:] if any(cell.strip() for cell in row)]


def read_nifty_chart_data() -> tuple[list[dict], list[dict]]:
    """Read the NIFTY OHLC candles and clean FVG rows from the new chart tabs."""
    candles = read_csv(NIFTY_LTP_URL)
    fvg_rows = []
    for row in read_csv(NIFTY_FVG_URL):
        timeframe = str(row.get("Timeframe", "")).strip().lower()
        try:
            bottom = float(str(row.get("FVG Bottom", "")).replace(",", ""))
            top = float(str(row.get("FVG Top", "")).replace(",", ""))
            created = datetime.strptime(str(row.get("FVG Created Time", "")).strip(), "%Y-%m-%d %H:%M:%S")
        except (TypeError, ValueError):
            continue
        if timeframe not in {"5m", "15m", "30m"} or bottom <= 0 or top <= 0:
            continue
        item = dict(row)
        item["FVG Bottom"] = min(bottom, top)
        item["FVG Top"] = max(bottom, top)
        item["_created_iso"] = created.isoformat(sep=" ")
        fvg_rows.append(item)
    return candles, fvg_rows


def latest_dated_tab(sheet_id: str, prefix: str, fallback_gid: str, preferred_day: date | None = None) -> tuple[str, str]:
    """Find the newest public tab named like PREFIX_YYYY-MM-DD."""
    key = (sheet_id, f"{prefix}:{preferred_day or 'latest'}")
    cached = _tab_cache.get(key)
    if cached and (datetime.now().astimezone() - cached[0]).total_seconds() < 300:
        return cached[1], cached[2]
    try:
        html = requests.get(f"https://docs.google.com/spreadsheets/d/{sheet_id}/htmlview", timeout=20).text
        candidates = []
        for name, gid in TAB_RE.findall(html):
            match = re.fullmatch(rf"{re.escape(prefix)}_(\d{{4}}-\d{{2}}-\d{{2}})", name)
            if match:
                candidates.append((date.fromisoformat(match.group(1)), name, gid))
        if candidates:
            if preferred_day:
                exact = [item for item in candidates if item[0] == preferred_day]
                prior = [item for item in candidates if item[0] <= preferred_day]
                chosen = exact[0] if exact else (max(prior) if prior else min(candidates, key=lambda item: abs(item[0] - preferred_day)))
            else:
                chosen = max(candidates)
            _, name, gid = chosen
            _tab_cache[key] = (datetime.now().astimezone(), name, gid)
            return name, gid
    except requests.RequestException:
        pass
    return f"{prefix}_fallback", fallback_gid


def add_stock_breadth(aggregate_rows: list[dict], stock_rows: list[dict]) -> list[dict]:
    """Attach nearest stock sentiment counts to each index-flow snapshot."""
    grouped: dict[datetime, dict[str, int]] = {}
    for row in stock_rows:
        try:
            stamp = datetime.strptime(row.get("Time", ""), "%d-%m-%Y %H:%M:%S")
        except ValueError:
            continue
        sentiment = str(row.get("SENTIMENT", "")).upper()
        counts = grouped.setdefault(stamp, {"bullish": 0, "bearish": 0, "neutral": 0})
        if "BULLISH" in sentiment:
            counts["bullish"] += 1
        elif "BEARISH" in sentiment:
            counts["bearish"] += 1
        else:
            counts["neutral"] += 1
    snapshots = sorted(grouped)
    for row in aggregate_rows:
        match = None
        try:
            stamp = datetime.strptime(row.get("Time", ""), "%d-%m-%Y %H:%M:%S")
            if snapshots:
                match = min(snapshots, key=lambda candidate: abs(candidate - stamp))
                if abs(match - stamp) > timedelta(minutes=7):
                    match = None
        except ValueError:
            pass
        counts = grouped.get(match, {})
        row["Bullish Stocks"] = str(counts.get("bullish", "—"))
        row["Bearish Stocks"] = str(counts.get("bearish", "—"))
        row["Neutral Stocks"] = str(counts.get("neutral", "—"))
    return aggregate_rows


def read_sheet() -> dict:
    aggregate_name, aggregate_gid = latest_dated_tab(SHEET_ID, "FLOW", SHEET_GID)
    aggregate_day_match = re.search(r"(\d{4}-\d{2}-\d{2})$", aggregate_name)
    aggregate_day = date.fromisoformat(aggregate_day_match.group(1)) if aggregate_day_match else None
    history_name, history_gid = latest_dated_tab(STOCK_SHEET_ID, "FLOW", STOCK_HISTORY_GID, aggregate_day)
    aggregate_url = f"https://docs.google.com/spreadsheets/d/{SHEET_ID}/export?format=csv&gid={aggregate_gid}"
    stock_history_url = f"https://docs.google.com/spreadsheets/d/{STOCK_SHEET_ID}/export?format=csv&gid={history_gid}"
    aggregate_rows = read_csv(aggregate_url)
    stock_rows = read_csv(STOCK_CSV_URL)
    stock_history_rows = read_csv(stock_history_url)
    aggregate_rows = add_stock_breadth(aggregate_rows, stock_history_rows)
    option_analysis_rows = read_option_analysis(OPTION_ANALYSIS_URL)
    nifty_candles, nifty_fvg_rows = read_nifty_chart_data()
    return {
        "source": {"aggregate": aggregate_url, "aggregate_tab": aggregate_name, "stocks": STOCK_CSV_URL, "stock_history": stock_history_url, "stock_history_tab": history_name, "option_analysis": OPTION_ANALYSIS_URL},
        "fetched_at": datetime.now().astimezone().isoformat(),
        "aggregate_rows": aggregate_rows[-200:],
        "stock_rows": stock_rows[-100:],
        "stock_history_rows": stock_history_rows[-10000:],
        "option_analysis_rows": option_analysis_rows,
        "nifty_chart": {"candles": nifty_candles[-500:], "fvg_rows": nifty_fvg_rows[-500:]},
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
            content_type = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".gif": "image/gif"}.get(target.suffix, "application/octet-stream")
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
    host = os.getenv("HOST", "0.0.0.0")
    print(f"Read-only Google Sheet dashboard listening on {host}:{port}")
    ThreadingHTTPServer((host, port), Handler).serve_forever()
