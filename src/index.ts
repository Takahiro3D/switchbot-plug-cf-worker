import { verifyBearerToken } from "./auth";
import { insertReadingsBatch, queryReadings, summarizeReadings } from "./db";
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    try {
      if (request.method === "GET" && url.pathname === "/health") {
        return Response.json({ status: "ok" });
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
