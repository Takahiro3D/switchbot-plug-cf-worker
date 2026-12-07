import { verifyBearerToken } from "./auth";
import { insertReadingsBatch, queryDashboardSeries, queryReadings, summarizeReadings } from "./db";
import {
  DEFAULT_MAX_GAP_SEC,
  DEFAULT_QUERY_LIMIT,
  MAX_QUERY_LIMIT,
  normalizeMac,
  parseTimestampMs,
  validateBatchPayload,
  ValidationError,
} from "./validation";

/**
 * Parse "from" and "to" query parameters into Unix epoch milliseconds.
 * If "from" is not provided, use the defaultFromMs value.
 * If "to" is not provided, use the current time.
 * Throws ValidationError if the parameters are invalid or if from > to.
 */
function parseTimeBounds(url: URL, defaultFromMs: number | null): {
  fromMs: number | null;
  toMs: number | null;
} {
  const fromParam = url.searchParams.get("from");
  const toParam = url.searchParams.get("to");

  let fromMs: number | null = defaultFromMs;
  if (fromParam !== null) {
    fromMs = parseTimestampMs(fromParam);
    if (fromMs === null) {
      throw new ValidationError("from must be a valid epoch ms or ISO 8601 string");
    }
  }

  let toMs: number | null = null;
  if (toParam !== null) {
    toMs = parseTimestampMs(toParam);
    if (toMs === null) {
      throw new ValidationError("to must be a valid epoch ms or ISO 8601 string");
    }
  }

  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    throw new ValidationError("from must be less than or equal to to");
  }

  return { fromMs, toMs };
}

/**
 * Parse an optional "mac" query parameter and normalize it.
 * Returns null if the parameter is not provided or empty.
 * Throws ValidationError if the parameter is provided but invalid.
 */
function parseOptionalMac(url: URL): string | null {
  const macParam = url.searchParams.get("mac");
  if (macParam === null || macParam.trim() === "") {
    return null;
  }
  const mac = normalizeMac(macParam);
  if (!mac) {
    throw new ValidationError("mac must be a valid MAC address");
  }
  return mac;
}

async function handleBatchIngest(request: Request, env: Env): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new ValidationError("Request body must be valid JSON");
  }

  const readings = validateBatchPayload(body);
  const receivedAtMs = Date.now();
  const { inserted, duplicatesIgnored } = await insertReadingsBatch(
    env.DB,
    readings,
    receivedAtMs,
  );

  console.log(
    JSON.stringify({
      message: "batch_ingested",
      received: readings.length,
      inserted,
      duplicates_ignored: duplicatesIgnored,
    }),
  );

  return Response.json({
    ok: true,
    received: readings.length,
    inserted,
    duplicates_ignored: duplicatesIgnored,
  });
}

async function handleGetReadings(url: URL, env: Env): Promise<Response> {
  const mac = parseOptionalMac(url);
  const { fromMs, toMs } = parseTimeBounds(url, null);

  const limitParam = url.searchParams.get("limit");
  let limit = DEFAULT_QUERY_LIMIT;
  if (limitParam !== null) {
    const parsed = Number(limitParam);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_QUERY_LIMIT) {
      throw new ValidationError(
        `limit must be an integer between 1 and ${MAX_QUERY_LIMIT}`,
      );
    }
    limit = parsed;
  }

  const orderParam = url.searchParams.get("order") ?? "desc";
  if (orderParam !== "asc" && orderParam !== "desc") {
    throw new ValidationError("order must be 'asc' or 'desc'");
  }

  const readings = await queryReadings(env.DB, {
    mac,
    fromMs,
    toMs,
    limit,
    order: orderParam,
  });

  return Response.json({
    count: readings.length,
    readings,
  });
}

async function handleGetSummary(url: URL, env: Env): Promise<Response> {
  const now = Date.now();
  const mac = parseOptionalMac(url);
  const { fromMs, toMs } = parseTimeBounds(url, now - 3_600_000);
  const resolvedFromMs = fromMs ?? now - 3_600_000;
  const resolvedToMs = toMs ?? now;

  if (resolvedFromMs > resolvedToMs) {
    throw new ValidationError("from must be less than or equal to to");
  }

  const maxGapParam = url.searchParams.get("max_gap_sec");
  let maxGapSec = DEFAULT_MAX_GAP_SEC;
  if (maxGapParam !== null) {
    const parsed = Number(maxGapParam);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 86_400) {
      throw new ValidationError("max_gap_sec must be between 0 and 86400");
    }
    maxGapSec = parsed;
  }

  const devices = await summarizeReadings(env.DB, {
    mac,
    fromMs: resolvedFromMs,
    toMs: resolvedToMs,
    maxGapSec,
  });

  return Response.json({
    from_ms: resolvedFromMs,
    to_ms: resolvedToMs,
    from: new Date(resolvedFromMs).toISOString(),
    to: new Date(resolvedToMs).toISOString(),
    max_gap_sec: maxGapSec,
    devices,
  });
}

function tokyoDateStart(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day) - 9 * 60 * 60 * 1000;
}

function parseDashboardPeriod(url: URL, now: Date): {
  period: "day" | "month" | "year";
  fromMs: number;
  toMs: number;
  bucketMs: number;
} {
  const period = url.searchParams.get("period") ?? "day";
  const value = url.searchParams.get("date");
  if (period === "day") {
    const date = value ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(now);
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!match) throw new ValidationError("date must use YYYY-MM-DD for period=day");
    const [, y, m, d] = match;
    const fromMs = tokyoDateStart(Number(y), Number(m), Number(d));
    const check = new Date(fromMs + 9 * 60 * 60 * 1000);
    if (check.getUTCFullYear() !== Number(y) || check.getUTCMonth() + 1 !== Number(m) || check.getUTCDate() !== Number(d)) {
      throw new ValidationError("date is not a valid calendar date");
    }
    return { period, fromMs, toMs: fromMs + 86_400_000, bucketMs: 900_000 };
  }
  if (period === "month") {
    const date = value ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit" }).format(now);
    const match = /^(\d{4})-(\d{2})$/.exec(date);
    if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) throw new ValidationError("date must use YYYY-MM for period=month");
    const year = Number(match[1]); const month = Number(match[2]);
    return { period, fromMs: tokyoDateStart(year, month, 1), toMs: tokyoDateStart(year, month + 1, 1), bucketMs: 86_400_000 };
  }
  if (period === "year") {
    const date = value ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric" }).format(now);
    if (!/^\d{4}$/.test(date)) throw new ValidationError("date must use YYYY for period=year");
    const year = Number(date);
    return { period, fromMs: tokyoDateStart(year, 1, 1), toMs: tokyoDateStart(year + 1, 1, 1), bucketMs: 31 * 86_400_000 };
  }
  throw new ValidationError("period must be 'day', 'month', or 'year'");
}

async function handleDashboardSeries(url: URL, env: Env): Promise<Response> {
  const macParam = url.searchParams.get("mac") ?? "0C:4E:A0:36:08:46";
  const mac = normalizeMac(macParam);
  if (!mac) throw new ValidationError("mac must be a valid MAC address");
  const range = parseDashboardPeriod(url, new Date());
  const maxGapParam = url.searchParams.get("max_gap_sec");
  const maxGapSec = maxGapParam === null ? 120 : Number(maxGapParam);
  if (!Number.isFinite(maxGapSec) || maxGapSec <= 0 || maxGapSec > 3600) {
    throw new ValidationError("max_gap_sec must be between 0 and 3600");
  }
  const series = await queryDashboardSeries(env.DB, { mac, ...range, maxGapSec });
  return Response.json(series, { headers: { "Cache-Control": "no-store" } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    try {
      if (request.method === "GET" && url.pathname === "/health") {
        return Response.json({ status: "ok" });
      }

      if (request.method === "GET" && url.pathname === "/dashboard-api/v1/series") {
        return await handleDashboardSeries(url, env);
      }

      if (url.pathname.startsWith("/v1/")) {
        const auth = await verifyBearerToken(request, env.API_TOKEN);
        if (!auth.ok) {
          return Response.json({ error: auth.error }, { status: auth.status });
        }
      }

      if (request.method === "POST" && url.pathname === "/v1/readings/batch") {
        return await handleBatchIngest(request, env);
      }

      if (request.method === "GET" && url.pathname === "/v1/readings") {
        return await handleGetReadings(url, env);
      }

      if (request.method === "GET" && url.pathname === "/v1/summary") {
        return await handleGetSummary(url, env);
      }

      const assets = (env as Env & { ASSETS?: { fetch(request: Request): Promise<Response> } }).ASSETS;
      if (assets) return await assets.fetch(request);

      return Response.json({ error: "Not found" }, { status: 404 });
    } catch (error) {
      if (error instanceof ValidationError) {
        return Response.json({ error: error.message }, { status: 400 });
      }

      const message = error instanceof Error ? error.message : String(error);
      console.error(
        JSON.stringify({
          message: "unhandled_error",
          method: request.method,
          path: url.pathname,
          error: message,
        }),
      );
      return Response.json({ error: "Internal server error" }, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
