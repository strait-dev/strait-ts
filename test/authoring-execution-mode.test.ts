import { describe, expect, test } from "bun:test";

import { defineJob } from "../src/authoring/job";
import { zodSchema } from "../src/index";

const mockSchema = zodSchema({
  parse: (input: unknown) => input as { value: string },
  toJSON: () => ({ type: "object" }),
});

describe("orchestration-only authoring (STR-506)", () => {
  describe("defineJob executionMode derivation", () => {
    test("emits execution_mode:'http' and endpoint_url when endpointUrl set", () => {
      const job = defineJob({
        name: "HTTP Job",
        slug: "http-job",
        projectId: "proj_1",
        endpointUrl: "https://worker.dev/jobs/x",
        schema: mockSchema,
      });

      const body = job.toRegistrationBody();
      expect(body.execution_mode).toBe("http");
      expect(body.endpoint_url).toBe("https://worker.dev/jobs/x");
    });

    test("emits execution_mode:'worker' and no endpoint_url when endpointUrl omitted", () => {
      const job = defineJob({
        name: "Worker Job",
        slug: "worker-job",
        projectId: "proj_1",
        schema: mockSchema,
      });

      const body = job.toRegistrationBody();
      expect(body.execution_mode).toBe("worker");
      expect(body.endpoint_url).toBeUndefined();
    });

    test("explicit executionMode overrides derivation", () => {
      const job = defineJob({
        name: "Explicit Worker",
        slug: "explicit-worker",
        projectId: "proj_1",
        endpointUrl: "https://worker.dev/jobs/y",
        executionMode: "worker",
        schema: mockSchema,
      });

      const body = job.toRegistrationBody();
      expect(body.execution_mode).toBe("worker");
      expect(body.endpoint_url).toBe("https://worker.dev/jobs/y");
    });

    test("registration body has no managed-mode fields", () => {
      const job = defineJob({
        name: "Pruned",
        slug: "pruned-job",
        projectId: "proj_1",
        schema: mockSchema,
      });

      const body = job.toRegistrationBody() as Record<string, unknown>;
      expect(body.machine_preset).toBeUndefined();
      expect(body.region).toBeUndefined();
      expect(body.preferred_regions).toBeUndefined();
    });
  });
});
