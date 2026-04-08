import { describe, expect, test } from "bun:test";

import {
  collectOpenApiPairs,
  diffContractPairs,
  formatContractPairDiff,
} from "../scripts/validate-contracts.shared";

describe("contract validation helpers", () => {
  test("collectOpenApiPairs returns every path and supported method pair", () => {
    const source = JSON.stringify({
      paths: {
        "/health": { get: {} },
        "/v1/jobs": { get: {}, post: {} },
        "/v1/jobs/{jobID}": { patch: {}, delete: {} },
      },
    });

    expect(collectOpenApiPairs(source)).toEqual([
      "GET /health",
      "GET /v1/jobs",
      "POST /v1/jobs",
      "PATCH /v1/jobs/{jobID}",
      "DELETE /v1/jobs/{jobID}",
    ]);
  });

  test("diffContractPairs reports both missing and extra generated pairs", () => {
    const diff = diffContractPairs(
      ["GET /health", "POST /v1/jobs", "DELETE /v1/jobs/{jobID}"],
      ["GET /health", "POST /v1/jobs", "PATCH /v1/jobs/{jobID}"]
    );

    expect(diff).toEqual({
      extraGenerated: ["DELETE /v1/jobs/{jobID}"],
      missingGenerated: ["PATCH /v1/jobs/{jobID}"],
    });
    expect(formatContractPairDiff(diff)).toContain(
      "Missing generated operations"
    );
    expect(formatContractPairDiff(diff)).toContain(
      "Extra generated operations"
    );
  });
});
