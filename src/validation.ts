import type { ReadingInput } from "./types";

export const MAX_BATCH_SIZE = 200;
export const MAX_QUERY_LIMIT = 500;
export const DEFAULT_QUERY_LIMIT = 50;
export const DEFAULT_MAX_GAP_SEC = 60;

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/**
 * Normalize a MAC address string to uppercase colon-separated form (XX:XX:XX:XX:XX:XX).
 * Returns null if the input is not a valid 48-bit MAC address.
 */
export function normalizeMac(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{12}$/.test(trimmed)) {
    const upper = trimmed.toUpperCase();
    return upper.match(/.{2}/g)?.join(":") ?? null;
  }
  if (/^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$/.test(trimmed)) {
    return trimmed.replaceAll("-", ":").toUpperCase();
  }
  return null;
}

/**
 * Parse a timestamp query parameter or payload field into Unix epoch milliseconds.
 * Accepts finite positive numbers, numeric strings, or ISO 8601 date strings.
 */
export function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) {
      return null;
    }
    return Math.trunc(raw);
  }
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  return Math.trunc(parsed);
}

function requireBoolean(value: unknown, fieldPath: string): boolean {
  if (typeof value !== "boolean") {
    throw new ValidationError(`${fieldPath} must be a boolean`);
  }
  return value;
}

function optionalBoolean(value: unknown, defaultValue: boolean, fieldPath: string): boolean {
  if (value === undefined) {
    return defaultValue;
  }
  return requireBoolean(value, fieldPath);
}

function requireIntInRange(
  value: unknown,
  min: number,
  max: number,
  fieldPath: string,
): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new ValidationError(`${fieldPath} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function validateReadingItem(item: unknown, index: number): ReadingInput {
  const prefix = `readings[${index}]`;
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    throw new ValidationError(`${prefix} must be an object`);
  }
  const obj = item as Record<string, unknown>;

  const mac = normalizeMac(obj.mac);
  if (!mac) {
    throw new ValidationError(`${prefix}.mac must be a valid MAC address`);
  }

  const tsRaw = obj.ts_ms !== undefined ? obj.ts_ms : obj.timestamp;
  const tsMs = parseTimestampMs(tsRaw);
  if (tsMs === null) {
    throw new ValidationError(
      `${prefix}.ts_ms (or timestamp) must be a valid epoch ms or ISO 8601 string`,
    );
  }

  const sequence = requireIntInRange(obj.sequence, 0, 255, `${prefix}.sequence`);
  const isOn = requireBoolean(obj.is_on, `${prefix}.is_on`);

  if (
    typeof obj.power_w !== "number" ||
    !Number.isFinite(obj.power_w) ||
    obj.power_w < 0 ||
    obj.power_w > 5000
  ) {
    throw new ValidationError(`${prefix}.power_w must be a number between 0 and 5000`);
  }
  const powerW = Math.round(obj.power_w * 10) / 10;

  const overload = optionalBoolean(obj.overload, false, `${prefix}.overload`);
  const delayFlag = optionalBoolean(obj.delay_flag, false, `${prefix}.delay_flag`);
  const timerFlag = optionalBoolean(obj.timer_flag, false, `${prefix}.timer_flag`);
  const syncUtcTimeFlag = optionalBoolean(
    obj.sync_utc_time_flag,
    false,
    `${prefix}.sync_utc_time_flag`,
  );

  const wifiRssi = requireIntInRange(obj.wifi_rssi, -128, 255, `${prefix}.wifi_rssi`);

  let bleRssi: number | null = null;
  if (obj.ble_rssi !== undefined && obj.ble_rssi !== null) {
    bleRssi = requireIntInRange(obj.ble_rssi, -128, 0, `${prefix}.ble_rssi`);
  }

  let sampleType: "change" | "heartbeat" = "change";
  if (obj.sample_type !== undefined && obj.sample_type !== null) {
    if (obj.sample_type !== "change" && obj.sample_type !== "heartbeat") {
      throw new ValidationError(`${prefix}.sample_type must be 'change' or 'heartbeat'`);
    }
    sampleType = obj.sample_type;
  }

  return {
    mac,
    ts_ms: tsMs,
    sequence,
    is_on: isOn,
    power_w: powerW,
    overload,
    delay_flag: delayFlag,
    timer_flag: timerFlag,
    sync_utc_time_flag: syncUtcTimeFlag,
    wifi_rssi: wifiRssi,
    ble_rssi: bleRssi,
    sample_type: sampleType,
  };
}

/**
 * Validate the JSON body of POST /v1/readings/batch.
 */
export function validateBatchPayload(body: unknown): ReadingInput[] {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ValidationError("Request body must be a JSON object");
  }
  const readingsRaw = (body as Record<string, unknown>).readings;
  if (!Array.isArray(readingsRaw)) {
    throw new ValidationError("readings must be an array");
  }
  if (readingsRaw.length === 0) {
    throw new ValidationError("readings must not be empty");
  }
  if (readingsRaw.length > MAX_BATCH_SIZE) {
    throw new ValidationError(`readings must contain at most ${MAX_BATCH_SIZE} items`);
  }

  return readingsRaw.map((item, idx) => validateReadingItem(item, idx));
}
