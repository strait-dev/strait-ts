import { describe, expect, test } from "bun:test";

import { defineAgent } from "../src/authoring/agent";
import { defineJob } from "../src/authoring/job";
import { step } from "../src/authoring/steps";
import { defineWorkflow } from "../src/authoring/workflow";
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

  describe("defineWorkflow executionMode derivation", () => {
    test("derives 'http' from endpointUrl", () => {
      const wf = defineWorkflow({
        name: "WF HTTP",
        slug: "wf-http",
        projectId: "proj_1",
        endpointUrl: "https://worker.dev/wf",
        steps: [step.job("a", "job_a")],
        schema: mockSchema,
      });

      const body = wf.toRegistrationBody();
      expect(body.execution_mode).toBe("http");
      expect(body.endpoint_url).toBe("https://worker.dev/wf");
    });

    test("derives 'worker' when endpointUrl omitted", () => {
      const wf = defineWorkflow({
        name: "WF Worker",
        slug: "wf-worker",
        projectId: "proj_1",
        steps: [step.job("a", "job_a")],
        schema: mockSchema,
      });

      const body = wf.toRegistrationBody();
      expect(body.execution_mode).toBe("worker");
      expect(body.endpoint_url).toBeUndefined();
    });

    test("explicit executionMode wins over derivation", () => {
      const wf = defineWorkflow({
        name: "WF Override",
        slug: "wf-override",
        projectId: "proj_1",
        endpointUrl: "https://worker.dev/wf",
        executionMode: "worker",
        steps: [step.job("a", "job_a")],
        schema: mockSchema,
      });

      const body = wf.toRegistrationBody();
      expect(body.execution_mode).toBe("worker");
    });
  });

  describe("defineAgent executionMode flow", () => {
    test("flows executionMode through to job registration", () => {
      const agent = defineAgent({
        name: "Worker Agent",
        slug: "worker-agent",
        projectId: "proj_1",
        executionMode: "worker",
        schema: mockSchema,
        run: () => ({}),
      });

      const body = agent.toRegistrationBody();
      expect(body.execution_mode).toBe("worker");
      expect(body.endpoint_url).toBeUndefined();
    });

    test("derives 'http' when endpointUrl set", () => {
      const agent = defineAgent({
        name: "HTTP Agent",
        slug: "http-agent",
        projectId: "proj_1",
        endpointUrl: "https://worker.dev/agent",
        schema: mockSchema,
        run: () => ({}),
      });

      const body = agent.toRegistrationBody();
      expect(body.execution_mode).toBe("http");
      expect(body.endpoint_url).toBe("https://worker.dev/agent");
    });

    test("registration body has no resource_class", () => {
      const agent = defineAgent({
        name: "Agent",
        slug: "agent-no-resource-class",
        projectId: "proj_1",
        schema: mockSchema,
        run: () => ({}),
      });

      const body = agent.toRegistrationBody() as Record<string, unknown>;
      expect(body.resource_class).toBeUndefined();
    });
  });

  describe("step builder", () => {
    test("no step type emits resource_class", () => {
      const wf = defineWorkflow({
        name: "Steps",
        slug: "wf-steps",
        projectId: "proj_1",
        steps: [
          step.job("j", "job_x"),
          step.ai("a", "job_ai"),
          step.approval("ap"),
          step.subWorkflow("sw", "wf_inner"),
          step.waitForEvent("we", "evt"),
          step.sleep("s", 10),
        ],
        schema: mockSchema,
      });

      const body = wf.toRegistrationBody();
      const steps = body.steps as readonly Record<string, unknown>[];
      for (const s of steps) {
        expect(s.resource_class).toBeUndefined();
      }
    });
  });
});
