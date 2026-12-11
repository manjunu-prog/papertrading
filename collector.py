"""Pull FYERS option-chain data and publish a JSON snapshot."""

from __future__ import annotations

import argparse
import json
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from server import REFRESH_SECONDS, flow


ROOT = Path(__file__).parent
OUTPUT_FILE = ROOT / "data" / "volume_data.json"
IST = ZoneInfo("Asia/Kolkata")


def collect(strike_count: int) -> dict:
    print(f"[{datetime.now(IST):%Y-%m-%d %H:%M:%S}] Pulling FYERS option-chain data…", flush=True)
    payload = flow(strike_count)
    OUTPUT_FILE.parent.mkdir(exist_ok=True)
    temporary = OUTPUT_FILE.with_suffix(".tmp")
    temporary.write_text(json.dumps(payload, indent=2))
    temporary.replace(OUTPUT_FILE)
    errors = [row for row in payload["rows"] if row["status"] != "OK"]
    print(f"[{datetime.now(IST):%H:%M:%S}] Saved {payload['totals']['available']}/{payload['totals']['instruments']} instruments", flush=True)
    if errors:
        print(f"First error: {errors[0].get('error', 'unknown error')}", flush=True)
    return payload


def main() -> None:
    parser = argparse.ArgumentParser(description="Publish NIFTY CE/PE volume data to JSON")
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--strikes", type=int, default=12)
    args = parser.parse_args()
    strike_count = max(5, min(25, args.strikes))
    if args.once:
        collect(strike_count)
        return
    while True:
        try:
            collect(strike_count)
        except Exception as exc:
            print(f"Collector error: {exc}", flush=True)
        time.sleep(REFRESH_SECONDS)


if __name__ == "__main__":
    main()
