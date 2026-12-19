import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";

const AUTH_HEADER = {
  Authorization: "Bearer test-secret-token",
  "Content-Type": "application/json",
};

describe("SwitchBot Plug Mini Worker", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM plug_readings").run();
  });

  it("GET /health returns 200 ok without auth", async () => {
    const res = await SELF.fetch("http://localhost/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("rejects /v1/* requests without or with invalid bearer token", async () => {
    const resNoAuth = await SELF.fetch("http://localhost/v1/readings");
    expect(resNoAuth.status).toBe(401);

    const resBadAuth = await SELF.fetch("http://localhost/v1/readings", {
      headers: { Authorization: "Bearer wrong-token" },
    });
    expect(resBadAuth.status).toBe(401);
  });

  it("ingests batch readings and ignores duplicates idempotently", async () => {
    const payload = {
      readings: [
        {
          mac: "0c:4e:a0:36:08:46",
          ts_ms: 1700000000000,
          sequence: 1,
          is_on: true,
          power_w: 12.34,
          wifi_rssi: 80,
          ble_rssi: -55,
        },
      ],
    };

    const res1 = await SELF.fetch("http://localhost/v1/readings/batch", {
      method: "POST",
      headers: AUTH_HEADER,
      body: JSON.stringify(payload),
    });
    expect(res1.status).toBe(200);
    expect(await res1.json()).toEqual({
      ok: true,
      received: 1,
      inserted: 1,
      duplicates_ignored: 0,
    });

    const res2 = await SELF.fetch("http://localhost/v1/readings/batch", {
      method: "POST",
      headers: AUTH_HEADER,
      body: JSON.stringify(payload),
    });
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({
      ok: true,
      received: 1,
      inserted: 0,
      duplicates_ignored: 1,
    });
  });

  it("queries stored readings via GET /v1/readings", async () => {
    await SELF.fetch("http://localhost/v1/readings/batch", {
      method: "POST",
      headers: AUTH_HEADER,
      body: JSON.stringify({
        readings: [
          {
            mac: "0C:4E:A0:36:08:46",
            ts_ms: 1700000000000,
            sequence: 1,
            is_on: true,
            power_w: 10.0,
            wifi_rssi: 80,
          },
          {
            mac: "0C:4E:A0:36:08:46",
            ts_ms: 1700000010000,
            sequence: 2,
            is_on: true,
            power_w: 20.0,
            wifi_rssi: 82,
          },
        ],
      }),
    });

    const res = await SELF.fetch(
      "http://localhost/v1/readings?mac=0c-4e-a0-36-08-46&order=asc",
      { headers: { Authorization: "Bearer test-secret-token" } },
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { count: number; readings: Array<{ power_w: number; mac: string }> };
    expect(data.count).toBe(2);
    expect(data.readings[0]?.mac).toBe("0C:4E:A0:36:08:46");
    expect(data.readings[0]?.power_w).toBe(10);
    expect(data.readings[1]?.power_w).toBe(20);
  });

  it("computes trapezoidal energy summary via GET /v1/summary", async () => {
    // 10s interval: 10W -> 20W => avg 15W * 10s = 150 Ws = 0.0417 Wh
    await SELF.fetch("http://localhost/v1/readings/batch", {
      method: "POST",
      headers: AUTH_HEADER,
      body: JSON.stringify({
        readings: [
          {
            mac: "0C:4E:A0:36:08:46",
            ts_ms: 1700000000000,
            sequence: 1,
            is_on: true,
            power_w: 10.0,
            wifi_rssi: 80,
          },
          {
            mac: "0C:4E:A0:36:08:46",
            ts_ms: 1700000010000,
            sequence: 2,
            is_on: true,
            power_w: 20.0,
            wifi_rssi: 80,
          },
        ],
      }),
    });

    const res = await SELF.fetch(
      "http://localhost/v1/summary?from=1700000000000&to=1700000010000",
      { headers: { Authorization: "Bearer test-secret-token" } },
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      devices: Array<{
        mac: string;
        reading_count: number;
        covered_seconds: number;
        energy_wh: number;
        avg_power_w: number;
      }>;
    };
    expect(data.devices).toHaveLength(1);
    expect(data.devices[0]?.reading_count).toBe(2);
    expect(data.devices[0]?.covered_seconds).toBe(10);
    expect(data.devices[0]?.avg_power_w).toBe(15);
    expect(data.devices[0]?.energy_wh).toBeCloseTo(0.0417, 4);
  });

  it("serves dashboard buckets without exposing the Bearer API and clips Tokyo day boundaries", async () => {
    const start = Date.UTC(2024, 0, 1, 15); // 2024-01-02 00:00 Asia/Tokyo
    await SELF.fetch("http://localhost/v1/readings/batch", {
      method: "POST", headers: AUTH_HEADER,
      body: JSON.stringify({ readings: [
        { mac: "0C:4E:A0:36:08:46", ts_ms: start - 30_000, sequence: 1, is_on: true, power_w: 10, wifi_rssi: 80 },
        { mac: "0C:4E:A0:36:08:46", ts_ms: start + 30_000, sequence: 2, is_on: false, power_w: 20, overload: true, wifi_rssi: 80 },
        { mac: "0C:4E:A0:36:08:46", ts_ms: start + 90_000, sequence: 3, is_on: true, power_w: 30, wifi_rssi: 80 },
        { mac: "AA:BB:CC:DD:EE:FF", ts_ms: start + 30_000, sequence: 2, is_on: true, power_w: 500, wifi_rssi: 80 },
      ] }),
    });

    const res = await SELF.fetch("http://localhost/dashboard-api/v1/series?period=day&date=2024-01-02&mac=0c-4e-a0-36-08-46");
    expect(res.status).toBe(200);
    const data = await res.json() as {
      timezone: string; from_ms: number; to_ms: number; buckets: Array<{
        start_ms: number; energy_wh: number; covered_seconds: number; missing_seconds: number;
        reading_count: number; on_reading_count: number; overload_count: number;
      }>;
    };
    expect(data.timezone).toBe("Asia/Tokyo");
    expect(data.from_ms).toBe(start);
    expect(data.to_ms).toBe(start + 86_400_000);
    expect(data.buckets).toHaveLength(96);
    expect(data.buckets[0]?.energy_wh).toBeCloseTo(0.4167, 4);
    expect(data.buckets[0]?.covered_seconds).toBe(90);
    expect(data.buckets[0]?.missing_seconds).toBe(810);
    expect(data.buckets[0]?.reading_count).toBe(2);
    expect(data.buckets[0]?.on_reading_count).toBe(1);
    expect(data.buckets[0]?.overload_count).toBe(1);
    expect(data.buckets[1]?.reading_count).toBe(0);
  });

  it("aggregates calendar months and years into daily and monthly buckets", async () => {
    const readings = [
      { mac: "0C:4E:A0:36:08:46", ts_ms: Date.UTC(2024, 0, 31, 15), sequence: 1, is_on: true, power_w: 10, wifi_rssi: 80 },
      { mac: "0C:4E:A0:36:08:46", ts_ms: Date.UTC(2024, 1, 1, 15), sequence: 2, is_on: true, power_w: 20, wifi_rssi: 80 },
      { mac: "0C:4E:A0:36:08:46", ts_ms: Date.UTC(2024, 11, 1, 15), sequence: 3, is_on: true, power_w: 30, wifi_rssi: 80 },
    ];
    await SELF.fetch("http://localhost/v1/readings/batch", { method: "POST", headers: AUTH_HEADER, body: JSON.stringify({ readings }) });
    const month = await SELF.fetch("http://localhost/dashboard-api/v1/series?period=month&date=2024-02");
    const monthData = await month.json() as { buckets: Array<{ start_ms: number; reading_count: number }> };
    expect(monthData.buckets).toHaveLength(29);
    expect(monthData.buckets[0]?.start_ms).toBe(Date.UTC(2024, 0, 31, 15));
    expect(monthData.buckets[0]?.reading_count).toBe(1);
    const year = await SELF.fetch("http://localhost/dashboard-api/v1/series?period=year&date=2024");
    const yearData = await year.json() as { buckets: Array<{ start_ms: number; reading_count: number }> };
    expect(yearData.buckets).toHaveLength(12);
    expect(yearData.buckets[1]?.start_ms).toBe(Date.UTC(2024, 0, 31, 15));
    expect(yearData.buckets[11]?.reading_count).toBe(1);
  });

  it("validates dashboard input without requiring API_TOKEN", async () => {
    const res = await SELF.fetch("http://localhost/dashboard-api/v1/series?period=week&date=2024-01-01");
    expect(res.status).toBe(400);
  });

  it("returns 400 on validation errors", async () => {
    const badMacRes = await SELF.fetch("http://localhost/v1/readings/batch", {
      method: "POST",
      headers: AUTH_HEADER,
      body: JSON.stringify({
        readings: [
          {
            mac: "invalid-mac",
            ts_ms: 1700000000000,
            sequence: 1,
            is_on: true,
            power_w: 10,
            wifi_rssi: 80,
          },
        ],
      }),
    });
    expect(badMacRes.status).toBe(400);

    const emptyRes = await SELF.fetch("http://localhost/v1/readings/batch", {
      method: "POST",
      headers: AUTH_HEADER,
      body: JSON.stringify({ readings: [] }),
    });
    expect(emptyRes.status).toBe(400);
  });

  it("supports optional sample_type ('change' | 'heartbeat') with backward-compatible default", async () => {
    const ingestRes = await SELF.fetch("http://localhost/v1/readings/batch", {
      method: "POST",
      headers: AUTH_HEADER,
      body: JSON.stringify({
        readings: [
          {
            mac: "0C:4E:A0:36:08:46",
            ts_ms: 1700000000000,
            sequence: 10,
            is_on: true,
            power_w: 12.3,
            wifi_rssi: 70,
          },
          {
            mac: "0C:4E:A0:36:08:46",
            ts_ms: 1700000060000,
            sequence: 10,
            is_on: true,
            power_w: 12.3,
            wifi_rssi: 70,
            sample_type: "heartbeat",
          },
        ],
      }),
    });
    expect(ingestRes.status).toBe(200);

    const listRes = await SELF.fetch(
      "http://localhost/v1/readings?mac=0C:4E:A0:36:08:46&order=asc",
      { headers: AUTH_HEADER },
    );
    expect(listRes.status).toBe(200);
    const body = (await listRes.json()) as {
      readings: Array<{ ts_ms: number; sample_type: string }>;
    };
    expect(body.readings).toHaveLength(2);
    expect(body.readings[0]?.sample_type).toBe("change");
    expect(body.readings[1]?.sample_type).toBe("heartbeat");

    const badSampleTypeRes = await SELF.fetch("http://localhost/v1/readings/batch", {
      method: "POST",
      headers: AUTH_HEADER,
      body: JSON.stringify({
        readings: [
          {
            mac: "0C:4E:A0:36:08:46",
            ts_ms: 1700000120000,
            sequence: 10,
            is_on: true,
            power_w: 12.3,
            wifi_rssi: 70,
            sample_type: "invalid",
          },
        ],
      }),
    });
    expect(badSampleTypeRes.status).toBe(400);
  });
});
