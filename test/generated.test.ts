/**
 * The generated REST client: the committed files match what `contracts/openapi.json` generates, names come from
 * the spec, and the terminal run statuses match the server's shapes.
 */
import { describe, expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Path } from "effect";
import shapes from "../contracts/protocol/shapes.json";
import {
  domainName,
  methodName,
  readSpec,
  render,
} from "../scripts/generate-contracts";
import { operations } from "../src/client/_generated/operations";
import { ENDED_RUN_STATUSES } from "../src/client/status";

const root = `${import.meta.dir}/..`;

describe("generated REST client", () => {
  test("the committed files are what contracts/openapi.json generates", async () => {
    const stale = await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const files = yield* render(yield* readSpec(root));
        const entries = Object.entries(files);
        const current = yield* Effect.forEach(entries, ([file]) =>
          fs.readFileString(path.join(root, file))
        );
        return entries
          .filter(([, text], index) => current[index] !== text)
          .map(([file]) => file);
      }).pipe(Effect.provide(BunServices.layer))
    );
    expect(stale).toEqual([]);
  });

  test("a domain comes from the tag and a method from the operation id without the noun", () => {
    expect(domainName("Job Groups")).toBe("jobGroups");
    expect(methodName("list-run-events", "Runs")).toBe("listEvents");
    expect(methodName("trigger-job", "Jobs")).toBe("trigger");
    expect(operations["trigger-job"]).toMatchObject({
      method: "POST",
      path: "/v2/jobs/{job_id}/trigger",
      domain: "jobs",
      name: "trigger",
    });
    expect(operations["create-pipeline"]).toMatchObject({
      path: "/v2/pipelines",
      domain: "pipelines",
      name: "create",
    });
  });

  test("every operation but the health checks is on the v2 API", () => {
    const paths = Object.values(operations).map((operation) => operation.path);
    expect(paths.filter((path) => !path.startsWith("/v2/"))).toEqual([
      "/health",
      "/health/ready",
    ]);
  });

  test("the ended run statuses are the terminal statuses of contracts/protocol/shapes.json", () => {
    const ended: readonly string[] = ENDED_RUN_STATUSES;
    expect([...ended].sort()).toEqual(
      [...shapes.values["child_run.status"]].sort()
    );
  });
});
