# switchbot-plug-cf-worker

Cloudflare Workers + D1 backend for storing and querying SwitchBot Plug Mini BLE telemetry.

## Endpoints

- `GET /health` — Health check (`200 {"status":"ok"}`, no auth)
- `POST /v1/readings/batch` — Ingest up to 200 raw readings per request (`INSERT OR IGNORE` idempotent)
- `GET /v1/readings` — Query stored readings (`mac`, `from`, `to`, `limit`, `order`)
- `GET /v1/summary` — Per-device energy (`energy_wh`) and power summary via trapezoidal integration (`mac`, `from`, `to`, `max_gap_sec`)

All `/v1/*` endpoints require `Authorization: Bearer <API_TOKEN>`.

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

```bash
npm install
cp .dev.vars.example .dev.vars
npm run typecheck
npm test
npm run dev
```

## Deploy (with `cf` CLI)

```bash
npm run deploy
```

Set the `API_TOKEN` secret and apply `migrations/0001_create_plug_readings.sql` to your D1 database before production use.
