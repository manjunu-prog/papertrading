"""Standalone FYERS-backed NIFTY CE/PE volume dashboard server."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo

import pyotp
import requests
from fyers_apiv3 import fyersModel


ROOT = Path(__file__).parent
STATIC = ROOT / "static"
DATA_FILE = ROOT / "data" / "snapshots.json"
VOLUME_DATA_FILE = ROOT / "data" / "volume_data.json"
IST = ZoneInfo("Asia/Kolkata")
REFRESH_SECONDS = 180
SNAPSHOT_LOCK = threading.Lock()
CLIENT_LOCK = threading.Lock()
CLIENT = None
ACTIVE_ACCESS_TOKEN = ""
RUNTIME_CREDENTIALS: dict[str, str] = {}


def load_dotenv_file() -> dict[str, str]:
    values: dict[str, str] = {}
    path = ROOT / ".env"
    # Accept .env.example as a local fallback for convenience, but real
    # credentials should be moved to .env and excluded from source control.
    if not path.exists():
        path = ROOT / ".env.example"
    if not path.exists():
        return values
    try:
        for raw_line in path.read_text().splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip().strip("\"'")
    except OSError:
        pass
    return values


DOTENV = load_dotenv_file()

NIFTY_50 = [
    "ADANIENT", "ADANIPORTS", "APOLLOHOSP", "ASIANPAINT", "AXISBANK",
    "BAJAJ-AUTO", "BAJFINANCE", "BAJAJFINSV", "BEL", "BHARTIARTL",
    "CIPLA", "COALINDIA", "DRREDDY", "EICHERMOT", "ETERNAL", "GRASIM",
    "HCLTECH", "HDFCBANK", "HDFCLIFE", "HEROMOTOCO", "HINDALCO",
    "HINDUNILVR", "ICICIBANK", "INDUSINDBK", "INFY", "ITC", "JIOFIN",
    "JSWSTEEL", "KOTAKBANK", "LT", "M&M", "MARUTI", "MAXHEALTH",
    "NESTLEIND", "NTPC", "ONGC", "POWERGRID", "RELIANCE", "SBILIFE",
    "SBIN", "SHRIRAMFIN", "SUNPHARMA", "TATACONSUM", "TATASTEEL",
    "TCS", "TECHM", "TITAN", "TRENT", "ULTRACEMCO", "WIPRO",
]


def env(name: str, default: str = "") -> str:
    return os.getenv(name, DOTENV.get(name, default)).strip()


def credentials() -> dict[str, str]:
    defaults = {
        "FY_ID": env("FYERS_FY_ID"),
        "PIN": env("FYERS_PIN"),
        "TOTP_KEY": env("FYERS_TOTP_KEY"),
        "APP_ID": env("FYERS_APP_ID"),
        "APP_SECRET": env("FYERS_APP_SECRET"),
        "REDIRECT_URI": env("FYERS_REDIRECT_URI", "https://trade.fyers.in/api-login/redirect-uri/index.html"),
    }
    defaults.update({key: value for key, value in RUNTIME_CREDENTIALS.items() if value})
    return defaults


def use_access_token() -> bool:
    # A supplied token takes precedence over OTP mode. Remove the token from
    # .env when OTP login is intentionally desired.
    return bool(env("FYERS_ACCESS_TOKEN"))


def require_credentials() -> None:
    cfg = credentials()
    if use_access_token() and env("FYERS_ACCESS_TOKEN"):
        missing = [key for key in ("APP_ID",) if not cfg.get(key)]
    else:
        missing = [key for key, value in cfg.items() if not value]
    if missing:
        raise RuntimeError("Missing FYERS environment variables: " + ", ".join("FYERS_" + key for key in missing if key != "REDIRECT_URI"))


def response_json(response: requests.Response, step: str) -> dict:
    try:
        return response.json()
    except ValueError as exc:
        body = (response.text or "").strip().replace("\n", " ")[:240]
        detail = body or "empty response body"
        raise RuntimeError(f"FYERS {step} returned HTTP {response.status_code}: {detail}") from exc


def login() -> fyersModel.FyersModel:
    global ACTIVE_ACCESS_TOKEN
    require_credentials()
    cfg = credentials()
    session = requests.Session()
    b64 = lambda value: base64.b64encode(value.encode()).decode()
    response = response_json(session.post("https://api-t2.fyers.in/vagator/v2/send_login_otp_v2", json={"fy_id": b64(cfg["FY_ID"]), "app_id": "2"}, timeout=20), "OTP request")
    request_key = response.get("request_key")
    if not request_key:
        raise RuntimeError(f"FYERS OTP request failed: {response}")
    response = response_json(session.post("https://api-t2.fyers.in/vagator/v2/verify_otp", json={"request_key": request_key, "otp": pyotp.TOTP(cfg["TOTP_KEY"]).now()}, timeout=20), "OTP verification")
    request_key = response.get("request_key")
    if not request_key:
        raise RuntimeError(f"FYERS OTP verification failed: {response}")
    response = response_json(session.post("https://api-t2.fyers.in/vagator/v2/verify_pin_v2", json={"request_key": request_key, "identity_type": "pin", "identifier": b64(cfg["PIN"])}, timeout=20), "PIN verification")
    login_token = response.get("data", {}).get("access_token")
    if not login_token:
        raise RuntimeError(f"FYERS PIN verification failed: {response}")
    response = response_json(session.post("https://api-t1.fyers.in/api/v3/token", headers={"Authorization": f"Bearer {login_token}"}, json={"fyers_id": cfg["FY_ID"], "app_id": cfg["APP_ID"], "redirect_uri": cfg["REDIRECT_URI"], "appType": "100", "code_challenge": "", "state": "nifty_volume_dashboard", "scope": "", "nonce": "", "response_type": "code", "create_cookie": True}, timeout=20), "token request")
    auth_url = response.get("Url")
    if not auth_url:
        raise RuntimeError(f"FYERS auth URL failed: {response}")
    auth_code = parse_qs(urlparse(auth_url).query).get("auth_code", [""])[0]
    # Current FYERS API docs define appIdHash from app_id:app_secret.
    app_hash = hashlib.sha256(f"{cfg['APP_ID']}:{cfg['APP_SECRET']}".encode()).hexdigest()
    response = response_json(session.post("https://api-t1.fyers.in/api/v3/validate-authcode", json={"grant_type": "authorization_code", "appIdHash": app_hash, "code": auth_code}, timeout=20), "auth-code validation")
    token = response.get("access_token")
    if not token:
        raise RuntimeError(f"FYERS auth-code validation failed: {response}")
    ACTIVE_ACCESS_TOKEN = token
    return fyersModel.FyersModel(client_id=f"{cfg['APP_ID']}-100", token=token, is_async=False, log_path="")


def client() -> fyersModel.FyersModel:
    global CLIENT
    if CLIENT is None:
        with CLIENT_LOCK:
            if CLIENT is None:
                cfg = credentials()
                token = env("FYERS_ACCESS_TOKEN")
                if use_access_token() and token:
                    require_credentials()
                    CLIENT = fyersModel.FyersModel(client_id=f"{cfg['APP_ID']}-100", token=token, is_async=False, log_path="")
                else:
                    CLIENT = login()
    return CLIENT


def option_chain(symbol: str, strike_count: int) -> list[dict]:
    client()
    cfg = credentials()
    token = env("FYERS_ACCESS_TOKEN") or ACTIVE_ACCESS_TOKEN
    if ":" in token:
        token = token.split(":", 1)[1]
    app_id = cfg["APP_ID"] if cfg["APP_ID"].endswith("-100") else f"{cfg['APP_ID']}-100"
    response = requests.get(
        "https://api-t1.fyers.in/data/options-chain-v3",
        params={"symbol": symbol, "strikecount": int(strike_count), "greeks": "0"},
        headers={"Authorization": f"{app_id}:{token}"},
        timeout=20,
    )
    try:
        payload = response.json()
    except ValueError as exc:
        raise RuntimeError(f"FYERS option-chain returned HTTP {response.status_code}: {response.text[:240]}") from exc
    if response.status_code >= 400 or payload.get("s") != "ok":
        raise RuntimeError(payload.get("message", f"FYERS option-chain failed: HTTP {response.status_code}"))
    return payload.get("data", {}).get("optionsChain", [])


def totals(items: list[dict]) -> dict[str, float]:
    output = {"ce_volume": 0.0, "pe_volume": 0.0, "ce_oi": 0.0, "pe_oi": 0.0}
    for item in items:
        option_type = item.get("option_type")
        if option_type not in {"CE", "PE"}:
            continue
        prefix = option_type.lower()
        output[f"{prefix}_volume"] += float(item.get("volume") or item.get("vol") or 0)
        output[f"{prefix}_oi"] += float(item.get("oi") or item.get("open_interest") or 0)
    return output


def snapshots() -> dict:
    try:
        return json.loads(DATA_FILE.read_text()) if DATA_FILE.exists() else {}
    except (OSError, ValueError):
        return {}


def published_volume_data() -> dict | None:
    try:
        return json.loads(VOLUME_DATA_FILE.read_text()) if VOLUME_DATA_FILE.exists() else None
    except (OSError, ValueError):
        return None


def write_snapshots(data: dict) -> None:
    DATA_FILE.parent.mkdir(exist_ok=True)
    DATA_FILE.write_text(json.dumps(data, indent=2))


def flow(strike_count: int = 12) -> dict:
    now = datetime.now(IST)
    session = now.date().isoformat()
    old = snapshots()
    # Authenticate before creating workers.  Otherwise 51 workers can all
    # enter the login flow together and invalidate one another's OTP sessions.
    client()
    instruments = [("NIFTY 50", "NSE:NIFTY50-INDEX", "Index")] + [(name, f"NSE:{name}-EQ", "Stock") for name in NIFTY_50]

    def fetch(item: tuple[str, str, str]) -> dict:
        name, symbol, kind = item
        try:
            current = totals(option_chain(symbol, strike_count))
            previous = old.get(symbol, {}) if old.get(symbol, {}).get("session") == session else {}
            ce_added = max(0.0, current["ce_volume"] - float(previous.get("ce_volume", current["ce_volume"])))
            pe_added = max(0.0, current["pe_volume"] - float(previous.get("pe_volume", current["pe_volume"])))
            return {"name": name, "symbol": symbol, "kind": kind, **current, "ce_added": ce_added, "pe_added": pe_added, "status": "OK"}
        except Exception as exc:
            return {"name": name, "symbol": symbol, "kind": kind, "ce_volume": 0, "pe_volume": 0, "ce_oi": 0, "pe_oi": 0, "ce_added": 0, "pe_added": 0, "status": "Error", "error": str(exc)}

    rows = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = [pool.submit(fetch, item) for item in instruments]
        for future in as_completed(futures):
            rows.append(future.result())

    with SNAPSHOT_LOCK:
        write_snapshots({row["symbol"]: {"session": session, "ce_volume": row["ce_volume"], "pe_volume": row["pe_volume"], "updated_at": now.isoformat()} for row in rows if row["status"] == "OK"})

    for row in rows:
        row["net_added"] = row["ce_added"] - row["pe_added"]
        row["total_added"] = row["ce_added"] + row["pe_added"]
        row["flow"] = "CE DOMINANT" if row["ce_added"] > row["pe_added"] * 1.15 else "PE DOMINANT" if row["pe_added"] > row["ce_added"] * 1.15 else "BALANCED" if row["total_added"] else "NEUTRAL"
    rows.sort(key=lambda row: row["total_added"], reverse=True)
    ok = [row for row in rows if row["status"] == "OK"]
    ce_total = sum(row["ce_added"] for row in ok)
    pe_total = sum(row["pe_added"] for row in ok)
    return {"updated_at": now.isoformat(), "refresh_seconds": REFRESH_SECONDS, "rows": rows, "totals": {"ce_added": ce_total, "pe_added": pe_total, "net_added": ce_total - pe_total, "available": len(ok), "instruments": len(rows)}}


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
        if parsed.path == "/api/health":
            self.send_json({"ok": True, "configured": all(credentials().get(key) for key in ("FY_ID", "APP_ID", "APP_SECRET")), "connected": CLIENT is not None})
            return
        if parsed.path == "/api/flow":
            try:
                payload = published_volume_data()
                if payload is None:
                    self.send_json({"error": "No JSON snapshot yet. Start collector.py first."}, 404)
                else:
                    self.send_json(payload)
            except Exception as exc:
                self.send_json({"error": str(exc)}, 500)
            return
        target = STATIC / ("index.html" if parsed.path == "/" else parsed.path.lstrip("/"))
        if target.exists() and target.is_file() and STATIC in target.parents:
            content_type = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}.get(target.suffix, "application/octet-stream")
            data = target.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        self.send_error(404)

    def do_POST(self) -> None:
        global CLIENT, RUNTIME_CREDENTIALS
        if urlparse(self.path).path != "/api/auth":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            values = json.loads(self.rfile.read(length).decode("utf-8"))
            required = {"FY_ID", "PIN", "TOTP_KEY", "APP_ID", "APP_SECRET", "REDIRECT_URI"}
            if not required.issubset(values) or any(not str(values.get(key, "")).strip() for key in required):
                self.send_json({"error": "Please fill in all FYERS credential fields."}, 400)
                return
            with CLIENT_LOCK:
                RUNTIME_CREDENTIALS = {key: str(values[key]).strip() for key in required}
                CLIENT = login()
            self.send_json({"ok": True, "message": "FYERS connected"})
        except Exception as exc:
            with CLIENT_LOCK:
                CLIENT = None
            self.send_json({"error": str(exc)}, 401)

    def log_message(self, format: str, *args) -> None:
        print(f"[{datetime.now(IST).strftime('%H:%M:%S')}] {format % args}")


if __name__ == "__main__":
    host = env("HOST", "127.0.0.1")
    port = int(env("PORT", "8080"))
    print(f"NIFTY Volume Dashboard running at http://{host}:{port}")
    ThreadingHTTPServer((host, port), Handler).serve_forever()
