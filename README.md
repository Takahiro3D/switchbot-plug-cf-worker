# switchbot-plug-cf-worker

Cloudflare Workers + D1 backend for storing and querying SwitchBot Plug Mini BLE telemetry.

[![CI](https://github.com/Takahiro3D/switchbot-plug-cf-worker/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Takahiro3D/switchbot-plug-cf-worker/actions/workflows/ci.yml?query=branch%3Amain)

## Endpoints

- `GET /health` — Health check (`200 {"status":"ok"}`, no auth)
- `POST /v1/readings/batch` — Ingest up to 200 raw readings per request (`INSERT OR IGNORE` idempotent)
- `GET /v1/readings` — Query stored readings (`mac`, `from`, `to`, `limit`, `order`)
- `GET /v1/summary` — Per-device energy (`energy_wh`) and power summary via trapezoidal integration (`mac`, `from`, `to`, `max_gap_sec`)
- `GET /dashboard-api/v1/series` — Dashboard-ready, D1-bucketed daily/monthly/yearly series. This endpoint is public in the validation Worker; protect it with Cloudflare Access in production.

All `/v1/*` endpoints require `Authorization: Bearer <API_TOKEN>`.
The dashboard and its `/dashboard-api/*` endpoint do not use `API_TOKEN`; in production, put Cloudflare Access in front of both paths. The browser never receives the API token.

## Dashboard

The Worker serves `public/index.html` through Workers Static Assets. Open `/` to see
the dashboard. The default device is `0C:4E:A0:36:08:46`; another MAC can be
selected by adding `?mac=<MAC>` to the page URL. The public series endpoint also
accepts `mac`, `period=day|month|year`, and `date` (`YYYY-MM-DD`, `YYYY-MM`, or
`YYYY`). Dates are interpreted in `Asia/Tokyo`; returned timestamps remain UTC.

Daily views contain 15-minute buckets; monthly views contain daily buckets; yearly
views contain monthly buckets. D1 returns only bucket aggregates. Each bucket
reports covered and missing seconds. A power sample is held until the next sample;
intervals longer than 120 seconds are reported as missing and excluded from energy.
The first interval can use the last sample before the selected period so energy at
the period boundary is included. OFF and Overload flags are shown as sample counts;
stored `power_w` is integrated without correction.

The current Python BLE scanner defaults to suppressing consecutive advertisements
with the same Sequence No (`--all` disables that behavior). Since the device
increments Sequence No on status updates, this is change driven telemetry rather
than a periodic heartbeat. The dashboard therefore marks long intervals as missing
instead of assuming the last value persisted. Reliable sampling during unchanged
states requires the client/server follow-up tracked in
[issue #6](https://github.com/Takahiro3D/switchbot-plug-cf-worker/issues/6).

## API usage

### Authentication

Send the API token as a Bearer token:

```http
Authorization: Bearer <API_TOKEN>
```

`GET /health` is public and does not require authentication.

### `POST /v1/readings/batch`

Ingest up to 200 normalized readings in one request.

```json
{
  "readings": [
    {
      "mac": "0C:4E:A0:36:08:46",
      "ts_ms": 1700000000000,
      "sequence": 1,
      "is_on": true,
      "power_w": 12.3,
      "overload": false,
      "delay_flag": false,
      "timer_flag": false,
      "sync_utc_time_flag": false,
      "wifi_rssi": -45,
      "ble_rssi": -55
    }
  ]
}
```

Required fields:

| Field | Description |
| --- | --- |
| `mac` | 48-bit MAC address. Colons or hyphens may be used, or the address may contain 12 hexadecimal characters. |
| `ts_ms` | Positive epoch timestamp in milliseconds. An ISO 8601 string or numeric string is also accepted. |
| `sequence` | Integer from 0 through 255. |
| `is_on` | Boolean indicating whether the plug is on. |
| `power_w` | Number from 0 through 5000. Rounded to one decimal place. |
| `wifi_rssi` | Integer from -128 through 255. |

Optional fields default to `false`:

- `overload`
- `delay_flag`
- `timer_flag`
- `sync_utc_time_flag`

`ble_rssi` is optional. If present, it must be an integer from -128 through 0.

Duplicate rows are ignored using the unique key `(mac, ts_ms, sequence)`.

Success response:

```json
{
  "ok": true,
  "received": 1,
  "inserted": 1,
  "duplicates_ignored": 0
}
```

### `GET /v1/readings`

Query stored readings.

```text
GET /v1/readings?mac=0C:4E:A0:36:08:46&from=1700000000000&to=1700000010000&limit=100&order=asc
```

| Parameter | Description |
| --- | --- |
| `mac` | Optional MAC address filter. |
| `from` | Optional lower timestamp bound, as epoch milliseconds or an ISO 8601 string. |
| `to` | Optional upper timestamp bound, as epoch milliseconds or an ISO 8601 string. |
| `limit` | Optional integer from 1 through 500. Default: 50. |
| `order` | Optional `asc` or `desc`. Default: `desc`. |

Success response:

```json
{
  "count": 1,
  "readings": [
    {
      "id": 1,
      "mac": "0C:4E:A0:36:08:46",
      "ts_ms": 1700000000000,
      "timestamp": "2023-11-14T22:13:20.000Z",
      "sequence": 1,
      "is_on": true,
      "power_w": 12.3,
      "overload": false,
      "delay_flag": false,
      "timer_flag": false,
      "sync_utc_time_flag": false,
      "wifi_rssi": -45,
      "ble_rssi": -55,
      "received_at_ms": 1700000001000
    }
  ]
}
```

### `GET /v1/summary`

Get per-device power and energy summaries computed with trapezoidal integration.

```text
GET /v1/summary?mac=0C:4E:A0:36:08:46&from=1700000000000&to=1700000010000&max_gap_sec=60
```

| Parameter | Description |
| --- | --- |
| `mac` | Optional MAC address filter. |
| `from` | Optional lower timestamp bound. Defaults to one hour before the current time. |
| `to` | Optional upper timestamp bound. Defaults to the current time. |
| `max_gap_sec` | Maximum interval between readings included in integration, from greater than 0 through 86400 seconds. Default: 60. |

The summary query is limited to 50,000 readings. A query exceeding this limit must be narrowed by `mac` or the time range.

Success response:

```json
{
  "from_ms": 1700000000000,
  "to_ms": 1700000010000,
  "from": "2023-11-14T22:13:20.000Z",
  "to": "2023-11-14T22:15:10.000Z",
  "max_gap_sec": 60,
  "devices": [
    {
      "mac": "0C:4E:A0:36:08:46",
      "reading_count": 2,
      "on_reading_count": 2,
      "first_ts_ms": 1700000000000,
      "last_ts_ms": 1700000010000,
      "first_timestamp": "2023-11-14T22:13:20.000Z",
      "last_timestamp": "2023-11-14T22:15:10.000Z",
      "covered_seconds": 10,
      "gaps_skipped": 0,
      "energy_wh": 0.0417,
      "avg_power_w": 15,
      "min_power_w": 10,
      "max_power_w": 20
    }
  ]
}
```

`energy_wh` is calculated from consecutive readings whose interval is no greater than `max_gap_sec`. Longer intervals are counted as gaps and do not contribute energy.

## Error responses

Validation errors return HTTP `400`:

```json
{
  "error": "readings must contain at most 200 items"
}
```

Authentication failures return HTTP `401`:

```json
{
  "error": "Invalid Bearer token"
}
```

A missing or empty `API_TOKEN` configuration returns HTTP `500`:

```json
{
  "error": "Server authentication is not configured"
}
```

## Development

The repository includes `wrangler.validation.toml` for the shared validation
Worker and its dedicated D1 database. It contains resource identifiers, not
credentials. For local development:

```bash
npm install
cp .dev.vars.example .dev.vars
npm run types
npm run typecheck
npm test
npm run dev -- --config wrangler.validation.toml
```

## CI and validation previews

Pull requests and pushes to `main` run `npm ci`, type checking, tests, and a
dry-run build on the triggering commit. On pull requests, a same-repository
change then deploys a Worker named
`switchbot-plug-worker-pr-<number>` and runs API smoke tests with synthetic
data. The preview URL and smoke-test result are posted to the pull request.
Closing the pull request deletes its Worker. Fork pull requests never receive
Cloudflare secrets and fail the required `fork-pr-check`.

On pushes to `main`, the existing
`switchbot-plug-worker-validation` Worker is updated and smoke-tested. Its URL
is `https://switchbot-plug-worker-validation.<CLOUDFLARE_WORKERS_SUBDOMAIN>.workers.dev`;
the latest run and result are available in the
[main CI workflow](https://github.com/Takahiro3D/switchbot-plug-cf-worker/actions/workflows/ci.yml?query=branch%3Amain).

Both kinds of preview use the shared, non-production D1 database configured in
`wrangler.validation.toml`. Smoke tests write synthetic readings to that
database. Do not use real device data or production credentials in previews.

### GitHub configuration

Configure these repository secrets:

- `CLOUDFLARE_API_TOKEN`: Cloudflare API token scoped to the account with
  permission to manage Workers and D1.
- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare account ID used by Wrangler.
- `PREVIEW_API_TOKEN`: a dedicated non-production Bearer token for the
  validation Workers.

Configure this repository variable:

- `CLOUDFLARE_WORKERS_SUBDOMAIN`: the account's `workers.dev` subdomain, without
  `.workers.dev`.

Require these status checks on pull requests targeting `main`:
`CI / ci`, `CI / fork-pr-check`, and `CI / preview`. In particular,
`CI / fork-pr-check` must be required so fork pull requests cannot be merged.

## Production

Production resources, credentials, and release procedures are intentionally
not provided by this repository or its CI setup. Each deployer is responsible
for managing their own production configuration and release process. Keep
production credentials out of source control and public CI, and use a
production database separate from the validation database.
