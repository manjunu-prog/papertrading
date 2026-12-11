# NIFTY Volume Dashboard

Standalone web dashboard for CE/PE option volume flow using FYERS data. This
folder is independent of `OptionTerminal` and does not import or modify it.
The collector talks to FYERS; the browser dashboard reads only JSON.

## Run

```bash
cd /Users/apple/NiftyVolumeDashboard
python3 -m pip install -r requirements.txt
export FYERS_FY_ID="..."
export FYERS_PIN="..."
export FYERS_TOTP_KEY="..."
export FYERS_APP_ID="..."
export FYERS_APP_SECRET="..."
# Terminal 1: collect data every 3 minutes
python3 collector.py

# Terminal 2: serve the dashboard from JSON
python3 server.py
```

Alternatively, copy `.env.example` to `.env`, replace its blank values, and
run `python3 collector.py`; the collector loads `.env` automatically. Never
keep real credentials in `.env.example`.

Open http://127.0.0.1:8080. For a one-time pull, use
`python3 collector.py --once`. The first collector snapshot establishes the
session baseline; volume added is reported from the next collector snapshot.

To isolate FYERS authentication from the collector, run:

```bash
python3 test_direct_pull.py
```

This prompts for App ID and access token, calls the same direct endpoint used
by the Google Sheets script, prints the response status and CE/PE totals, and
saves a successful response to `data/direct_test.json`.

FYERS option-chain volume is cumulative for the session. The app persists only
the latest baseline in `data/snapshots.json` and publishes the dashboard data
to `data/volume_data.json`; credentials are read from environment variables
and are never written to disk.

If FYERS returns HTTP 429, stop retrying OTP temporarily and wait for the
rate limit to clear. Prefer starting the app with `FYERS_ACCESS_TOKEN` when you
already have a valid token from your existing FYERS tool.
