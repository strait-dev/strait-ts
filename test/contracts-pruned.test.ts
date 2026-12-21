import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { generatedOperations } from "../src/internal/contracts/_generated/contracts";

const MANUAL_PRUNE_HEADER_PATTERN = /^[\s\S]*?\n\nimport/u;

const schemaSource = readFileSync(
  join(import.meta.dir, "..", "src/internal/schema/_generated/schema.ts"),
  "utf-8"
);

const operationsSource = readFileSync(
  join(import.meta.dir, "..", "src/internal/types/_generated/operations.ts"),
  "utf-8"
);

const componentSchemaLine = (name: string): string => {
  const marker = `componentSchemas["${name}"]`;
  const idx = schemaSource.indexOf(marker);
  if (idx === -1) {
    throw new Error(`schema "${name}" not found in generated source`);
  }
  const end = schemaSource.indexOf("\n", idx);
  return schemaSource.slice(idx, end === -1 ? undefined : end);
};

describe("STR-509 — managed-mode prune", () => {
  test("generated operations no longer include the regions or cli_auth tags", () => {
    const tags = new Set(generatedOperations.map((op) => op.tag as string));
    expect(tags.has("Regions")).toBe(false);
    expect(tags.has("CLI Auth")).toBe(false);
    expect(tags.has("CLI")).toBe(false);
  });

  test("getV1Regions and the three CLI auth operations are gone", () => {
    const ids = new Set(generatedOperations.map((op) => op.id as string));
    expect(ids.has("getV1Regions")).toBe(false);
    expect(ids.has("postV1CliAuthDeviceCode")).toBe(false);
    expect(ids.has("postV1CliAuthToken")).toBe(false);
    expect(ids.has("postV1CliDeviceCodesApprove")).toBe(false);
  });

  test("CreateJobRequest no longer carries managed-mode placement fields", () => {
    const line = componentSchemaLine("CreateJobRequest");
    expect(line).not.toContain('"machine_preset"');
    expect(line).not.toContain('"region"');
    expect(line).not.toContain('"preferred_regions"');
  });

  test("UpdateJobRequest no longer carries managed-mode placement fields", () => {
    const line = componentSchemaLine("UpdateJobRequest");
    expect(line).not.toContain('"machine_preset"');
    expect(line).not.toContain('"region"');
    expect(line).not.toContain('"preferred_regions"');
  });

  test("Job and JobVersion responses no longer carry placement fields", () => {
    const job = componentSchemaLine("Job");
    expect(job).not.toContain('"machine_preset"');
    expect(job).not.toContain('"region"');
    expect(job).not.toContain('"preferred_regions"');

    const jobVersion = componentSchemaLine("JobVersion");
    expect(jobVersion).not.toContain('"machine_preset"');
    expect(jobVersion).not.toContain('"region"');
  });

  test("WorkflowStep schemas no longer carry resource_class", () => {
    expect(componentSchemaLine("WorkflowStep")).not.toContain(
      '"resource_class"'
    );
    expect(componentSchemaLine("WorkflowStepRequest")).not.toContain(
      '"resource_class"'
    );
  });

  test("operation type maps no longer reference pruned operation IDs", () => {
    // strip the leading MANUAL_PRUNE comment block so its IDs don't trigger false positives
    const body = operationsSource.replace(
      MANUAL_PRUNE_HEADER_PATTERN,
      "import"
    );
    expect(body).not.toContain('"getV1Regions"');
    expect(body).not.toContain('"postV1CliAuthDeviceCode"');
    expect(body).not.toContain('"postV1CliAuthToken"');
    expect(body).not.toContain('"postV1CliDeviceCodesApprove"');
  });
});
