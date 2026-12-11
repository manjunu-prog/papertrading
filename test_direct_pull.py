"""Minimal direct FYERS options-chain test.

This intentionally bypasses OTP login, the SDK wrapper, and the dashboard.
"""

from __future__ import annotations

import getpass
import json
from pathlib import Path

import requests


URL = "https://api-t1.fyers.in/data/options-chain-v3"
OUTPUT = Path(__file__).parent / "data" / "direct_test.json"


def main() -> None:
    print("Direct FYERS options-chain test")
    print("Credentials are used only for this test and are not saved in source code.\n")
    app_id = input("App ID: ").strip()
    token = getpass.getpass("Final access token (not authorization code): ").strip()
    symbol = input("Symbol [NSE:NIFTY50-INDEX]: ").strip() or "NSE:NIFTY50-INDEX"
    strikes_text = input("Strike count [10]: ").strip() or "10"

    if not app_id or not token:
        raise SystemExit("App ID and access token are required.")

    # Accept either a raw token or the Google-Sheets-style app_id:token value.
    if ":" in token:
        token = token.split(":", 1)[1]
    client_id = app_id if app_id.endswith("-100") else f"{app_id}-100"
    response = requests.get(
        URL,
        params={"symbol": symbol, "strikecount": int(strikes_text), "greeks": "0"},
        headers={"Authorization": f"{client_id}:{token}"},
        timeout=30,
    )

    print(f"\nHTTP status: {response.status_code}")
    print(f"Content-Type: {response.headers.get('content-type', '(none)')}")
    print(f"Response body length: {len(response.content)}")
    try:
        payload = response.json()
    except ValueError:
        print(f"Response body repr: {response.text[:1000]!r}")
        raise SystemExit("FYERS returned a non-JSON response.")

    if response.status_code >= 400 or payload.get("s") != "ok":
        print(json.dumps(payload, indent=2)[:4000])
        raise SystemExit("FYERS rejected the request.")

    chain = payload.get("data", {}).get("optionsChain", [])
    ce_volume = sum(float(row.get("volume") or 0) for row in chain if row.get("option_type") == "CE" and row.get("strike_price") != -1)
    pe_volume = sum(float(row.get("volume") or 0) for row in chain if row.get("option_type") == "PE" and row.get("strike_price") != -1)
    print(f"Options returned: {len(chain)}")
    print(f"CE volume: {ce_volume:,.0f}")
    print(f"PE volume: {pe_volume:,.0f}")

    OUTPUT.parent.mkdir(exist_ok=True)
    OUTPUT.write_text(json.dumps(payload, indent=2))
    print(f"Saved response to {OUTPUT}")


if __name__ == "__main__":
    main()
