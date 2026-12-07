const workerUrl = process.env.WORKER_URL?.replace(/\/+$/, "");
const apiToken = process.env.API_TOKEN;

if (!workerUrl || !apiToken) {
  throw new Error("WORKER_URL and API_TOKEN must be configured.");
}

async function requestJson(path, init, retries = 5) {
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const response = await fetch(`${workerUrl}${path}`, init);
    const body = await response.text();
    let data;

    try {
      data = JSON.parse(body);
    } catch {
      throw new Error(`${path} returned non-JSON response (HTTP ${response.status}).`);
    }

    if (response.ok) {
      return data;
    }

    const isSecretPropagationDelay =
      response.status === 500 &&
      data?.error === "Server authentication is not configured";
    if (isSecretPropagationDelay && attempt < retries) {
      console.log(`Waiting for Worker secret propagation (attempt ${attempt}/${retries})...`);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      continue;
    }

    throw new Error(`${path} returned HTTP ${response.status}: ${body}`);
  }
}

const health = await requestJson("/health");
if (health.status !== "ok") {
  throw new Error("GET /health returned an unexpected response.");
}
console.log("GET /health passed.");

const reading = {
  mac: "02:00:00:00:00:01",
  ts_ms: 1_800_000_000_000,
  sequence: 1,
  is_on: true,
  power_w: 12.3,
  overload: false,
  delay_flag: false,
  timer_flag: false,
  sync_utc_time_flag: false,
  wifi_rssi: 70,
  ble_rssi: -42,
};
const headers = {
  Authorization: `Bearer ${apiToken}`,
  "Content-Type": "application/json",
};

const ingest = await requestJson("/v1/readings/batch", {
  method: "POST",
  headers,
  body: JSON.stringify({ readings: [reading] }),
});
if (ingest.ok !== true || ingest.received !== 1) {
  throw new Error("POST /v1/readings/batch did not accept the synthetic reading.");
}
console.log("POST /v1/readings/batch passed.");

const query = new URLSearchParams({
  mac: reading.mac,
  from: String(reading.ts_ms),
  to: String(reading.ts_ms),
});
const result = await requestJson(`/v1/readings?${query}`, {
  headers: { Authorization: `Bearer ${apiToken}` },
});
if (
  !Array.isArray(result.readings) ||
  !result.readings.some(
    (item) =>
      item.mac === reading.mac &&
      item.ts_ms === reading.ts_ms &&
      item.sequence === reading.sequence,
  )
) {
  throw new Error("GET /v1/readings did not return the synthetic reading.");
}
console.log("GET /v1/readings passed.");

const dashboardMac = "02:00:00:00:00:02";
const tokyoNow = new Date(Date.now() + 9 * 60 * 60 * 1000);
const dashboardDate = [
  tokyoNow.getUTCFullYear(),
  String(tokyoNow.getUTCMonth() + 1).padStart(2, "0"),
  String(tokyoNow.getUTCDate()).padStart(2, "0"),
].join("-");
const tokyoDayStartMs = Date.UTC(
  tokyoNow.getUTCFullYear(),
  tokyoNow.getUTCMonth(),
  tokyoNow.getUTCDate(),
) - 9 * 60 * 60 * 1000;
const dashboardReadings = [
  [8, 15], [8, 16], [8, 17],
  [12, 30], [12, 31], [12, 32],
].map(([hour, minute], index) => ({
  mac: dashboardMac,
  ts_ms: tokyoDayStartMs + hour * 3_600_000 + minute * 60_000,
  sequence: index + 1,
  is_on: true,
  power_w: [12.3, 24.8, 18.1, 7.4, 42.6, 31.2][index],
  overload: false,
  delay_flag: false,
  timer_flag: false,
  sync_utc_time_flag: false,
  wifi_rssi: 70,
  ble_rssi: -42,
}));
await requestJson("/v1/readings/batch", {
  method: "POST",
  headers,
  body: JSON.stringify({ readings: dashboardReadings }),
});
console.log("Inserted current-day dashboard demo readings.");

const dashboard = await requestJson(
  `/dashboard-api/v1/series?period=day&date=${dashboardDate}&mac=${encodeURIComponent(dashboardMac)}`,
);
const dashboardReadingCount = dashboard.buckets?.reduce(
  (sum, bucket) => sum + bucket.reading_count,
  0,
);
const dashboardEnergy = dashboard.buckets?.reduce(
  (sum, bucket) => sum + bucket.energy_wh,
  0,
);
if (
  dashboard.timezone !== "Asia/Tokyo" ||
  dashboard.buckets?.length !== 96 ||
  dashboardReadingCount !== dashboardReadings.length ||
  !(dashboardEnergy > 0)
) {
  throw new Error("GET /dashboard-api/v1/series did not return the synthetic dashboard readings.");
}
console.log("GET /dashboard-api/v1/series passed.");
console.log(`Smoke test passed for ${workerUrl}.`);
