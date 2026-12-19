/**
 * Types for SwitchBot Plug Mini readings and summaries.
 */

export type SampleType = "change" | "heartbeat";

/**
 * Normalized and validated device reading data.
 */
export interface ReadingInput {
  mac: string;
  ts_ms: number;
  sequence: number;
  is_on: boolean;
  power_w: number;
  overload: boolean;
  delay_flag: boolean;
  timer_flag: boolean;
  sync_utc_time_flag: boolean;
  wifi_rssi: number;
  ble_rssi: number | null;
  sample_type: SampleType;
}

/**
 * Device reading data as stored in SQLite.
 * Boolean database flags are represented as 0 or 1.
 */
export interface ReadingRow {
  id: number;
  mac: string;
  ts_ms: number;
  sequence: number;
  is_on: number;
  power_w: number;
  overload: number;
  delay_flag: number;
  timer_flag: number;
  sync_utc_time_flag: number;
  wifi_rssi: number;
  ble_rssi: number | null;
  sample_type: string;
  received_at_ms: number;
}

/**
 * Device reading data exposed by the API.
 * SQLite-derived flags are converted to boolean values.
 */
export interface ReadingResponse {
  id: number;
  mac: string;
  ts_ms: number;
  timestamp: string;
  sequence: number;
  is_on: boolean;
  power_w: number;
  overload: boolean;
  delay_flag: boolean;
  timer_flag: boolean;
  sync_utc_time_flag: boolean;
  wifi_rssi: number;
  ble_rssi: number | null;
  sample_type: SampleType;
  received_at_ms: number;
}

/**
 * Results of aggregating multiple reading data per device.
 */
export interface DeviceSummary {
  mac: string;
  reading_count: number;
  on_reading_count: number;
  first_ts_ms: number;
  last_ts_ms: number;
  first_timestamp: string;
  last_timestamp: string;
  covered_seconds: number;
  gaps_skipped: number;
  energy_wh: number;
  avg_power_w: number;
  min_power_w: number;
  max_power_w: number;
}

export interface DashboardBucket {
  start_ms: number;
  end_ms: number;
  energy_wh: number;
  avg_power_w: number | null;
  min_power_w: number | null;
  max_power_w: number | null;
  covered_seconds: number;
  missing_seconds: number;
  reading_count: number;
  on_reading_count: number;
  overload_count: number;
}

export interface DashboardSeries {
  mac: string;
  period: "day" | "month" | "year";
  timezone: "Asia/Tokyo";
  from_ms: number;
  to_ms: number;
  max_gap_sec: number;
  buckets: DashboardBucket[];
}
