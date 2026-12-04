# switchbot-plug-cf-worker

Cloudflare Workers + D1 backend for storing and querying SwitchBot Plug Mini BLE telemetry.

## Endpoints

- `GET /health` — Health check (`200 {"status":"ok"}`, no auth)
- `POST /v1/readings/batch` — Ingest up to 200 raw readings per request (`INSERT OR IGNORE` idempotent)
- `GET /v1/readings` — Query stored readings (`mac`, `from`, `to`, `limit`, `order`)
- `GET /v1/summary` — Per-device energy (`energy_wh`) and power summary via trapezoidal integration (`mac`, `from`, `to`, `max_gap_sec`)

All `/v1/*` endpoints require `Authorization: Bearer <API_TOKEN>`.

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
