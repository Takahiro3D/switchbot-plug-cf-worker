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
});
