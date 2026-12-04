-- Initial schema for SwitchBot Plug Mini raw BLE advertisement telemetry.
-- UNIQUE(mac, ts_ms, sequence) provides idempotent batch retries and acts as
-- the composite index for per-device time-range queries without extra write cost.

CREATE TABLE IF NOT EXISTS plug_readings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mac TEXT NOT NULL,
  ts_ms INTEGER NOT NULL,
  sequence INTEGER NOT NULL,
  is_on INTEGER NOT NULL,
  power_w REAL NOT NULL,
  overload INTEGER NOT NULL DEFAULT 0,
  delay_flag INTEGER NOT NULL DEFAULT 0,
  timer_flag INTEGER NOT NULL DEFAULT 0,
  sync_utc_time_flag INTEGER NOT NULL DEFAULT 0,
  wifi_rssi INTEGER NOT NULL,
  ble_rssi INTEGER,
  received_at_ms INTEGER NOT NULL,
  UNIQUE (mac, ts_ms, sequence)
);
