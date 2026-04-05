import { describe, expect, test } from "bun:test";

import {
  RunId,
  JobId,
  WorkflowId,
  WorkflowRunId,
  ProjectId,
  DeploymentId,
  EnvironmentId,
  EventSourceId,
  StepRunId,
  BatchOperationId,
} from "../src/ids";

describe("branded IDs", () => {
  test("RunId returns the input string unchanged at runtime", () => {
    expect(String(RunId("run_abc"))).toBe("run_abc");
  });

  test("JobId returns the input string unchanged at runtime", () => {
    expect(String(JobId("job_xyz"))).toBe("job_xyz");
  });

  test("all 10 constructors are runtime no-ops", () => {
    const value = "test-id-123";
    expect(String(RunId(value))).toBe(value);
    expect(String(JobId(value))).toBe(value);
    expect(String(WorkflowId(value))).toBe(value);
    expect(String(WorkflowRunId(value))).toBe(value);
    expect(String(ProjectId(value))).toBe(value);
    expect(String(DeploymentId(value))).toBe(value);
    expect(String(EnvironmentId(value))).toBe(value);
    expect(String(EventSourceId(value))).toBe(value);
    expect(String(StepRunId(value))).toBe(value);
    expect(String(BatchOperationId(value))).toBe(value);
  });

  test("branded IDs are usable as plain strings", () => {
    const id = RunId("run_123");
    expect(id.startsWith("run_")).toBe(true);
    expect(id.length).toBe(7);
    expect(`prefix-${id}`).toBe("prefix-run_123");
  });

  test("constructors accept empty string", () => {
    expect(String(RunId(""))).toBe("");
    expect(String(JobId(""))).toBe("");
  });

  test("constructors accept any string value", () => {
    expect(String(RunId("anything-goes"))).toBe("anything-goes");
    expect(String(ProjectId("123-456-789"))).toBe("123-456-789");
  });
});
