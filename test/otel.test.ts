import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { spawnSync } from "bun";

import { createOtelConfig } from "../src/otel";

describe("createOtelConfig", () => {
  test("returns default serviceName when not provided", () => {
    const config = createOtelConfig();
    expect(config.serviceName).toBe("strait-sdk");
  });

  test("uses custom serviceName when provided", () => {
    const config = createOtelConfig({ serviceName: "my-worker" });
    expect(config.serviceName).toBe("my-worker");
  });

  test("sets default trace and metrics endpoints", () => {
    const config = createOtelConfig();
    expect(config.traceEndpoint).toBe("http://localhost:4318/v1/traces");
    expect(config.metricsEndpoint).toBe("http://localhost:4318/v1/metrics");
  });

  test("merges custom resourceAttributes with SDK defaults", () => {
    const config = createOtelConfig({
      resourceAttributes: { "deployment.env": "staging" },
    });
    expect(config.resourceAttributes?.["sdk.name"]).toBe("@strait/ts");
    expect(config.resourceAttributes?.["sdk.language"]).toBe("typescript");
    expect(config.resourceAttributes?.["deployment.env"]).toBe("staging");
  });

  // A process of its own: Effect reads the environment once, when the process first asks for it.
  const warningOf = (env: string, options: object): string =>
    spawnSync({
      cmd: [
        process.execPath,
        "-e",
        `import { createOtelConfig } from "./src/otel"; createOtelConfig(${JSON.stringify(options)});`,
      ],
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, NODE_ENV: env },
    }).stderr.toString();

  test("warns in production when an endpoint is the local default, and only then", () => {
    const traceEndpoint = "https://otel.example/v1/traces";
    const metricsEndpoint = "https://otel.example/v1/metrics";
    expect(warningOf("production", { traceEndpoint })).toContain(
      "defaults to http://localhost:4318"
    );
    expect(warningOf("production", { traceEndpoint, metricsEndpoint })).toBe(
      ""
    );
    expect(warningOf("test", {})).toBe("");
  });
});
