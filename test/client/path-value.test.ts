/**
 * Every value that goes into the path of a request is checked before anything is sent.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { operations } from "../../src/client/_generated/operations";
import type { StraitError } from "../../src/client/errors";
import { RunId } from "../../src/client/ids";
import { pathProblem } from "../../src/client/path-value";
import { makeMemoryRunApi } from "../../src/job/run-api";
import { withApi } from "../support/contract-api";
import { httpRunApi } from "../support/fake-api";
import { collect, FLAVORS, rejection } from "./flavors";

const PARAMETER = /\{(?<name>[^}]+)\}/gu;
const WRONG = [".", "..", "...", "", "\ud800"];

test("only a value that is one part of a path is taken", () => {
  for (const wrong of WRONG) {
    expect(pathProblem(wrong)).toBeString();
  }
  for (const right of ["run_1", "a.b", ".env", "..a", "a/b", "%2e%2e", "é🙂"]) {
    expect(pathProblem(right)).toBeUndefined();
  }
});

for (const [flavor, make] of FLAVORS) {
  describe(`the ${flavor} client`, () => {
    test("refuses it in every parameter of every operation, and sends nothing", async () => {
      await withApi({}, async (api) => {
        const client = make({ baseUrl: api.url });
        let checked = 0;
        for (const operation of Object.values(operations)) {
          const names = [...operation.path.matchAll(PARAMETER)].map(
            (match) => match.groups?.name ?? ""
          );
          if (operation.stream) {
            continue;
          }
          for (const name of names) {
            const good = Object.fromEntries(names.map((each) => [each, "a"]));
            // biome-ignore lint/performance/noAwaitInLoops: one call after the other
            const error = await rejection(
              client.any(
                operation.domain,
                operation.name
              )({ path: { ...good, [name]: ".." } })
            );
            expect(error).toMatchObject({
              code: "strait.invalid_input",
              field: `path.${name}`,
            });
            checked += 1;
          }
        }
        expect(checked).toBeGreaterThan(100);
        expect(api.seen).toEqual([]);
      });
    });

    test("subscribe and waitForRun refuse it", async () => {
      await withApi({}, async (api) => {
        const client = make({ baseUrl: api.url });
        for (const wrong of WRONG) {
          for (const call of [
            collect(client.subscribe(RunId(wrong))),
            client.waitForRun(RunId(wrong)),
          ]) {
            // biome-ignore lint/performance/noAwaitInLoops: one call after the other
            expect(await rejection(call)).toMatchObject({
              code: "strait.invalid_input",
              field: "path.run_id",
            });
          }
        }
        expect(api.seen).toEqual([]);
      });
    });
  });
}

test("the in-memory run API refuses the keys that the run API over HTTP refuses", async () => {
  const memory = await Effect.runPromise(makeMemoryRunApi());
  let sent = 0;
  const http = await httpRunApi(() => {
    sent += 1;
    return Promise.resolve(new Response(null, { status: 500 }));
  });
  for (const api of [memory.api, http]) {
    const calls: readonly (readonly [
      string,
      Effect.Effect<unknown, StraitError>,
    ])[] = [
      ["path.state_key", api.getData("..")],
      ["path.state_key", api.deleteData("..")],
      ["path.memory_key", api.getMemory("..")],
      ["path.memory_key", api.setMemory("..", 1)],
      ["path.memory_key", api.deleteMemory("..")],
    ];
    for (const [field, call] of calls) {
      // biome-ignore lint/performance/noAwaitInLoops: one call after the other
      const error = await rejection(Effect.runPromise(call));
      expect(error).toMatchObject({ code: "strait.invalid_input", field });
    }
  }
  expect(await Effect.runPromise(memory.calls)).toEqual([]);
  expect(sent).toBe(0);
});
