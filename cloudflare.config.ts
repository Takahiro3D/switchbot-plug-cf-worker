import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "switchbot-plug-worker",
    entrypoint: "./src/index.ts",
    compatibilityDate: "2026-11-27",
    compatibilityFlags: ["nodejs_compat"],
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
      },
      traces: {
        enabled: true,
        //　Reduce the sampling rate as the number of devices increases.
        headSamplingRate: 1,
      },
    },
    env: {
      DB: bindings.d1({
        name: "switchbot-plug-db",
      }),
      API_TOKEN: bindings.secret(),
    },
  },
});
