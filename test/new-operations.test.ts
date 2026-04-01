import { describe, expect, test } from "bun:test";
import { Schema } from "effect";

import { createClient } from "../src/client";
import type { FetchLike } from "../src/runtime";

const makeJsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const noValidation = {
  responseSchema: Schema.Unknown,
  requestSchema: Schema.Unknown,
};

describe("new API operations — job pause/resume", () => {
  test("pauseJob sends POST to /v1/jobs/{jobID}/pause", async () => {
    let capturedUrl = "";
    let capturedMethod = "";

    const fetchImpl: FetchLike = (input, init) => {
      capturedUrl = String(input);
      capturedMethod = init?.method ?? "GET";
      return Promise.resolve(makeJsonResponse(200, { ok: true }));
    };

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.operationsPromise.postV1JobsByJobIDPause({
      pathParams: { jobID: "job_1" },
      ...noValidation,
    });

    expect(capturedMethod).toBe("POST");
    expect(capturedUrl).toContain("/v1/jobs/job_1/pause");
  });

  test("resumeJob sends POST to /v1/jobs/{jobID}/resume", async () => {
    let capturedUrl = "";

    const fetchImpl: FetchLike = (input) => {
      capturedUrl = String(input);
      return Promise.resolve(makeJsonResponse(200, { ok: true }));
    };

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.operationsPromise.postV1JobsByJobIDResume({
      pathParams: { jobID: "job_1" },
      ...noValidation,
    });

    expect(capturedUrl).toContain("/v1/jobs/job_1/resume");
  });

  test("high-level pauseJob and resumeJob exist on client", () => {
    const client = createClient({
      baseUrl: "https://api.test.io",
      auth: { type: "bearer", token: "tok" },
    });

    expect(typeof client.pauseJob).toBe("function");
    expect(typeof client.resumeJob).toBe("function");
  });
});

describe("new API operations — canary deployments", () => {
  test("createCanaryDeployment sends POST to /v1/canary-deployments", async () => {
    let capturedUrl = "";
    let capturedMethod = "";

    const fetchImpl: FetchLike = (input, init) => {
      capturedUrl = String(input);
      capturedMethod = init?.method ?? "GET";
      return Promise.resolve(makeJsonResponse(201, { id: "cd_1" }));
    };

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.operationsPromise.postV1CanaryDeployments({
      body: {},
      ...noValidation,
    });

    expect(capturedMethod).toBe("POST");
    expect(capturedUrl).toContain("/v1/canary-deployments");
  });

  test("getCanary sends GET to /v1/workflows/{workflowID}/canary", async () => {
    let capturedUrl = "";

    const fetchImpl: FetchLike = (input) => {
      capturedUrl = String(input);
      return Promise.resolve(makeJsonResponse(200, {}));
    };

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.operationsPromise.getV1WorkflowsByWorkflowIDCanary({
      pathParams: { workflowID: "wf_1" },
      ...noValidation,
    });

    expect(capturedUrl).toContain("/v1/workflows/wf_1/canary");
  });

  test("updateCanary sends PATCH to /v1/workflows/{workflowID}/canary", async () => {
    let capturedMethod = "";
    let capturedUrl = "";

    const fetchImpl: FetchLike = (input, init) => {
      capturedUrl = String(input);
      capturedMethod = init?.method ?? "GET";
      return Promise.resolve(makeJsonResponse(200, {}));
    };

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.operationsPromise.patchV1WorkflowsByWorkflowIDCanary({
      pathParams: { workflowID: "wf_1" },
      body: {},
      ...noValidation,
    });

    expect(capturedMethod).toBe("PATCH");
    expect(capturedUrl).toContain("/v1/workflows/wf_1/canary");
  });

  test("rollbackCanary sends POST to /v1/workflows/{workflowID}/canary/rollback", async () => {
    let capturedUrl = "";

    const fetchImpl: FetchLike = (input) => {
      capturedUrl = String(input);
      return Promise.resolve(makeJsonResponse(200, {}));
    };

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.operationsPromise.postV1WorkflowsByWorkflowIDCanaryRollback({
      pathParams: { workflowID: "wf_1" },
      ...noValidation,
    });

    expect(capturedUrl).toContain("/v1/workflows/wf_1/canary/rollback");
  });

  test("high-level canary functions exist on client", () => {
    const client = createClient({
      baseUrl: "https://api.test.io",
      auth: { type: "bearer", token: "tok" },
    });

    expect(typeof client.createCanaryDeployment).toBe("function");
    expect(typeof client.getCanary).toBe("function");
    expect(typeof client.updateCanary).toBe("function");
    expect(typeof client.rollbackCanary).toBe("function");
  });
});

describe("new API operations — workflow run comparison/compensation/debug", () => {
  test("getCompare sends GET with both run IDs in path", async () => {
    let capturedUrl = "";

    const fetchImpl: FetchLike = (input) => {
      capturedUrl = String(input);
      return Promise.resolve(makeJsonResponse(200, {}));
    };

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.operationsPromise.getV1WorkflowRunsByWorkflowRunIDCompareByOtherRunID(
      {
        pathParams: { workflowRunID: "wr_1", otherRunID: "wr_2" },
        ...noValidation,
      }
    );

    expect(capturedUrl).toContain("/v1/workflow-runs/wr_1/compare/wr_2");
  });

  test("getCompensationPlan sends GET to compensation-plan", async () => {
    let capturedUrl = "";

    const fetchImpl: FetchLike = (input) => {
      capturedUrl = String(input);
      return Promise.resolve(makeJsonResponse(200, {}));
    };

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.operationsPromise.getV1WorkflowRunsByWorkflowRunIDCompensationPlan(
      {
        pathParams: { workflowRunID: "wr_1" },
        ...noValidation,
      }
    );

    expect(capturedUrl).toContain("/v1/workflow-runs/wr_1/compensation-plan");
  });

  test("compensateWorkflowRun sends POST to compensate", async () => {
    let capturedUrl = "";
    let capturedMethod = "";

    const fetchImpl: FetchLike = (input, init) => {
      capturedUrl = String(input);
      capturedMethod = init?.method ?? "GET";
      return Promise.resolve(makeJsonResponse(200, {}));
    };

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.operationsPromise.postV1WorkflowRunsByWorkflowRunIDCompensate({
      pathParams: { workflowRunID: "wr_1" },
      ...noValidation,
    });

    expect(capturedMethod).toBe("POST");
    expect(capturedUrl).toContain("/v1/workflow-runs/wr_1/compensate");
  });

  test("getDebug sends GET to debug", async () => {
    let capturedUrl = "";

    const fetchImpl: FetchLike = (input) => {
      capturedUrl = String(input);
      return Promise.resolve(makeJsonResponse(200, {}));
    };

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.operationsPromise.getV1WorkflowRunsByWorkflowRunIDDebug({
      pathParams: { workflowRunID: "wr_1" },
      ...noValidation,
    });

    expect(capturedUrl).toContain("/v1/workflow-runs/wr_1/debug");
  });

  test("high-level workflow run functions exist on client", () => {
    const client = createClient({
      baseUrl: "https://api.test.io",
      auth: { type: "bearer", token: "tok" },
    });

    expect(typeof client.getCompare).toBe("function");
    expect(typeof client.getCompensationPlan).toBe("function");
    expect(typeof client.compensateWorkflowRun).toBe("function");
    expect(typeof client.getDebug).toBe("function");
  });
});

describe("new API operations — usage email preferences", () => {
  test("listEmailPreferences sends GET to /v1/usage/email-preferences", async () => {
    let capturedUrl = "";

    const fetchImpl: FetchLike = (input) => {
      capturedUrl = String(input);
      return Promise.resolve(makeJsonResponse(200, {}));
    };

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.operationsPromise.getV1UsageEmailPreferences({
      ...noValidation,
    });

    expect(capturedUrl).toContain("/v1/usage/email-preferences");
  });

  test("upsertEmailPreference sends PUT to /v1/usage/email-preferences", async () => {
    let capturedMethod = "";
    let capturedUrl = "";

    const fetchImpl: FetchLike = (input, init) => {
      capturedUrl = String(input);
      capturedMethod = init?.method ?? "GET";
      return Promise.resolve(makeJsonResponse(200, {}));
    };

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.operationsPromise.putV1UsageEmailPreferences({
      body: {},
      ...noValidation,
    });

    expect(capturedMethod).toBe("PUT");
    expect(capturedUrl).toContain("/v1/usage/email-preferences");
  });

  test("high-level email preference functions exist on client", () => {
    const client = createClient({
      baseUrl: "https://api.test.io",
      auth: { type: "bearer", token: "tok" },
    });

    expect(typeof client.listEmailPreferences).toBe("function");
    expect(typeof client.upsertEmailPreference).toBe("function");
  });
});
