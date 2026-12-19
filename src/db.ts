import type { DashboardBucket, DashboardSeries, DeviceSummary, ReadingInput, ReadingResponse, ReadingRow } from "./types";
import { ValidationError } from "./validation";

export const MAX_SUMMARY_ROWS = 50_000;

export interface QueryReadingsParams {
  mac: string | null;
  fromMs: number | null;
  toMs: number | null;
  limit: number;
  order: "asc" | "desc";
}

export interface SummaryQueryParams {
  mac: string | null;
  fromMs: number;
  toMs: number;
  maxGapSec: number;
}

export interface DashboardQueryParams {
  mac: string;
  period: "day" | "month" | "year";
  fromMs: number;
  toMs: number;
  bucketMs: number;
  maxGapSec: number;
}

interface DashboardSqlRow {
  bucket_start_ms: number;
  bucket_end_ms: number;
  energy_wh: number | null;
  covered_seconds: number | null;
  reading_count: number | null;
  on_reading_count: number | null;
  overload_count: number | null;
  min_power_w: number | null;
  max_power_w: number | null;
}

interface SummaryRow {
  mac: string;
  ts_ms: number;
  power_w: number;
  is_on: number;
}

function buildTimeRangeFilter(
  mac: string | null,
  fromMs: number | null,
  toMs: number | null,
): { whereSql: string; bindings: Array<string | number> } {
  const clauses: string[] = [];
  const bindings: Array<string | number> = [];

  if (mac !== null) {
    clauses.push("mac = ?");
    bindings.push(mac);
  }
  if (fromMs !== null) {
    clauses.push("ts_ms >= ?");
    bindings.push(fromMs);
  }
  if (toMs !== null) {
    clauses.push("ts_ms <= ?");
    bindings.push(toMs);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  return { whereSql, bindings };
}

function toReadingResponse(row: ReadingRow): ReadingResponse {
  return {
    id: row.id,
    mac: row.mac,
    ts_ms: row.ts_ms,
    timestamp: new Date(row.ts_ms).toISOString(),
    sequence: row.sequence,
    is_on: row.is_on === 1,
    power_w: row.power_w,
    overload: row.overload === 1,
    delay_flag: row.delay_flag === 1,
    timer_flag: row.timer_flag === 1,
    sync_utc_time_flag: row.sync_utc_time_flag === 1,
    wifi_rssi: row.wifi_rssi,
    ble_rssi: row.ble_rssi,
    sample_type: row.sample_type === "heartbeat" ? "heartbeat" : "change",
    received_at_ms: row.received_at_ms,
  };
}

/**
 * Insert a validated batch of telemetry rows using D1 batch() and INSERT OR IGNORE
 * so client retries remain idempotent.
 */
export async function insertReadingsBatch(
  db: D1Database,
  readings: ReadingInput[],
  receivedAtMs: number,
): Promise<{ inserted: number; duplicatesIgnored: number }> {
  const insertSql = `
    INSERT OR IGNORE INTO plug_readings (
      mac, ts_ms, sequence, is_on, power_w, overload,
      delay_flag, timer_flag, sync_utc_time_flag,
      wifi_rssi, ble_rssi, sample_type, received_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const template = db.prepare(insertSql);

  const statements = readings.map((r) =>
    template.bind(
      r.mac,
      r.ts_ms,
      r.sequence,
      r.is_on ? 1 : 0,
      r.power_w,
      r.overload ? 1 : 0,
      r.delay_flag ? 1 : 0,
      r.timer_flag ? 1 : 0,
      r.sync_utc_time_flag ? 1 : 0,
      r.wifi_rssi,
      r.ble_rssi,
      r.sample_type,
      receivedAtMs,
    ),
  );

  const results = await db.batch(statements);
  let inserted = 0;
  for (const res of results) {
    inserted += res.meta.changes ?? 0;
  }

  return {
    inserted,
    duplicatesIgnored: readings.length - inserted,
  };
}

/**
 * Fetch stored readings ordered by packet timestamp.
 */
export async function queryReadings(
  db: D1Database,
  params: QueryReadingsParams,
): Promise<ReadingResponse[]> {
  const { whereSql, bindings } = buildTimeRangeFilter(
    params.mac,
    params.fromMs,
    params.toMs,
  );
  const orderSql = params.order === "asc" ? "ASC" : "DESC";
  const sql = `
    SELECT
      id, mac, ts_ms, sequence, is_on, power_w, overload,
      delay_flag, timer_flag, sync_utc_time_flag,
      wifi_rssi, ble_rssi, sample_type, received_at_ms
    FROM plug_readings
    ${whereSql}
    ORDER BY ts_ms ${orderSql}, id ${orderSql}
    LIMIT ?
  `;

  const { results } = await db
    .prepare(sql)
    .bind(...bindings, params.limit)
    .all<ReadingRow>();

  return results.map(toReadingResponse);
}

function summarizeDeviceRows(rows: SummaryRow[], maxGapSec: number): DeviceSummary {
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;

  let energyWs = 0;
  let coveredSeconds = 0;
  let gapsSkipped = 0;
  let onCount = first.is_on === 1 ? 1 : 0;
  let sumPower = first.power_w;
  let minPower = first.power_w;
  let maxPower = first.power_w;

  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1]!;
    const curr = rows[i]!;

    if (curr.is_on === 1) {
      onCount += 1;
    }
    sumPower += curr.power_w;
    if (curr.power_w < minPower) {
      minPower = curr.power_w;
    }
    if (curr.power_w > maxPower) {
      maxPower = curr.power_w;
    }

    const dtSec = (curr.ts_ms - prev.ts_ms) / 1000;
    if (dtSec > 0 && dtSec <= maxGapSec) {
      energyWs += ((prev.power_w + curr.power_w) / 2) * dtSec;
      coveredSeconds += dtSec;
    } else if (dtSec > maxGapSec) {
      gapsSkipped += 1;
    }
  }

  const avgPowerW =
    coveredSeconds > 0 ? energyWs / coveredSeconds : sumPower / rows.length;

  return {
    mac: first.mac,
    reading_count: rows.length,
    on_reading_count: onCount,
    first_ts_ms: first.ts_ms,
    last_ts_ms: last.ts_ms,
    first_timestamp: new Date(first.ts_ms).toISOString(),
    last_timestamp: new Date(last.ts_ms).toISOString(),
    covered_seconds: Math.round(coveredSeconds * 1000) / 1000,
    gaps_skipped: gapsSkipped,
    energy_wh: Math.round((energyWs / 3600) * 10000) / 10000,
    avg_power_w: Math.round(avgPowerW * 100) / 100,
    min_power_w: minPower,
    max_power_w: maxPower,
  };
}

/**
 * Compute per-device short-term energy aggregation using trapezoidal integration
 * across consecutive readings within maxGapSec.
 */
export async function summarizeReadings(
  db: D1Database,
  params: SummaryQueryParams,
): Promise<DeviceSummary[]> {
  const { whereSql, bindings } = buildTimeRangeFilter(
    params.mac,
    params.fromMs,
    params.toMs,
  );
  const sql = `
    SELECT mac, ts_ms, power_w, is_on
    FROM plug_readings
    ${whereSql}
    ORDER BY mac ASC, ts_ms ASC
    LIMIT ?
  `;

  const { results } = await db
    .prepare(sql)
    .bind(...bindings, MAX_SUMMARY_ROWS + 1)
    .all<SummaryRow>();

  if (results.length > MAX_SUMMARY_ROWS) {
    throw new ValidationError(
      `Query matched more than ${MAX_SUMMARY_ROWS} readings; narrow the from/to window or filter by mac`,
    );
  }

  if (results.length === 0) {
    return [];
  }

  const grouped = new Map<string, SummaryRow[]>();
  for (const row of results) {
    const list = grouped.get(row.mac);
    if (list) {
      list.push(row);
    } else {
      grouped.set(row.mac, [row]);
    }
  }

  const summaries: DeviceSummary[] = [];
  for (const deviceRows of grouped.values()) {
    summaries.push(summarizeDeviceRows(deviceRows, params.maxGapSec));
  }
  return summaries;
}

/** Aggregate clipped constant-power intervals into bounded dashboard buckets in D1. */
export async function queryDashboardSeries(
  db: D1Database,
  params: DashboardQueryParams,
): Promise<DashboardSeries> {
  const bucketCount = params.period === "year" ? 12 : Math.ceil((params.toMs - params.fromMs) / params.bucketMs);
  const sql = `
    WITH RECURSIVE buckets(i, start_ms, end_ms) AS (
      SELECT 0, ?, CASE WHEN ? = 'year'
        THEN (strftime('%s', date(? / 1000 + 32400, 'unixepoch', 'start of month', '+1 month')) * 1000) - 32400000
        ELSE MIN(? + ?, ?) END
      UNION ALL
      SELECT i + 1, end_ms, CASE WHEN ? = 'year'
        THEN (strftime('%s', date(end_ms / 1000 + 32400, 'unixepoch', 'start of month', '+1 month')) * 1000) - 32400000
        ELSE MIN(end_ms + ?, ?) END
      FROM buckets WHERE i + 1 < ?
    ),
    selected AS (
      SELECT mac, ts_ms, power_w, is_on, overload
      FROM plug_readings WHERE mac = ? AND ts_ms = (
        SELECT MAX(ts_ms) FROM plug_readings WHERE mac = ? AND ts_ms < ?
      )
      UNION ALL
      SELECT mac, ts_ms, power_w, is_on, overload
      FROM plug_readings WHERE mac = ? AND ts_ms >= ? AND ts_ms < ?
    ),
    segments AS (
      SELECT ts_ms AS start_ms,
        LEAD(ts_ms) OVER (ORDER BY ts_ms) AS next_ms,
        power_w, is_on, overload
      FROM selected
    ),
    energy AS (
      SELECT b.i,
        SUM(CASE WHEN s.next_ms IS NOT NULL
          AND (s.next_ms - s.start_ms) <= ? * 1000
          THEN MAX(0, MIN(s.next_ms, b.end_ms) - MAX(s.start_ms, b.start_ms))
          ELSE 0 END) / 1000.0 AS covered_seconds,
        SUM(CASE WHEN s.next_ms IS NOT NULL
          AND (s.next_ms - s.start_ms) <= ? * 1000
          THEN s.power_w * MAX(0, MIN(s.next_ms, b.end_ms) - MAX(s.start_ms, b.start_ms))
          ELSE 0 END) / 3600000.0 AS energy_wh
      FROM buckets b LEFT JOIN segments s
        ON s.start_ms < b.end_ms AND COALESCE(s.next_ms, s.start_ms) > b.start_ms
      GROUP BY b.i
    ),
    samples AS (
      SELECT b.i AS i,
        COUNT(*) AS reading_count,
        SUM(is_on) AS on_reading_count,
        SUM(overload) AS overload_count,
        MIN(power_w) AS min_power_w,
        MAX(power_w) AS max_power_w,
        SUM(power_w) AS power_sum
      FROM buckets b JOIN selected ON ts_ms >= b.start_ms AND ts_ms < b.end_ms GROUP BY b.i
    )
    SELECT b.start_ms AS bucket_start_ms, b.end_ms AS bucket_end_ms,
      e.energy_wh, e.covered_seconds,
      COALESCE(s.reading_count, 0) AS reading_count,
      COALESCE(s.on_reading_count, 0) AS on_reading_count,
      COALESCE(s.overload_count, 0) AS overload_count,
      s.min_power_w, s.max_power_w
    FROM buckets b JOIN energy e ON e.i = b.i
    LEFT JOIN samples s ON s.i = b.i ORDER BY b.i
  `;
  const { results } = await db.prepare(sql).bind(
    params.fromMs, params.period, params.fromMs, params.fromMs, params.bucketMs, params.toMs,
    params.period, params.bucketMs, params.toMs, bucketCount,
    params.mac, params.mac, params.fromMs,
    params.mac, params.fromMs, params.toMs,
    params.maxGapSec, params.maxGapSec,
  ).all<DashboardSqlRow>();

  const buckets: DashboardBucket[] = results.map((row) => {
    const durationSec = (row.bucket_end_ms - row.bucket_start_ms) / 1000;
    const covered = Math.min(durationSec, row.covered_seconds ?? 0);
    return {
      start_ms: row.bucket_start_ms,
      end_ms: row.bucket_end_ms,
      energy_wh: Math.round((row.energy_wh ?? 0) * 10000) / 10000,
      avg_power_w: covered > 0 ? Math.round(((row.energy_wh ?? 0) * 3600 / covered) * 100) / 100 : null,
      min_power_w: row.min_power_w,
      max_power_w: row.max_power_w,
      covered_seconds: Math.round(covered * 1000) / 1000,
      missing_seconds: Math.round((durationSec - covered) * 1000) / 1000,
      reading_count: row.reading_count ?? 0,
      on_reading_count: row.on_reading_count ?? 0,
      overload_count: row.overload_count ?? 0,
    };
  });
  return {
    mac: params.mac,
    period: params.period,
    timezone: "Asia/Tokyo",
    from_ms: params.fromMs,
    to_ms: params.toMs,
    max_gap_sec: params.maxGapSec,
    buckets,
  };
}
