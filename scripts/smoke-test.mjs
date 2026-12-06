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
console.log(`Smoke test passed for ${workerUrl}.`);
