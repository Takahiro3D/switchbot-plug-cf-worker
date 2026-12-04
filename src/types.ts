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
}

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
  received_at_ms: number;
}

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
  received_at_ms: number;
}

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
