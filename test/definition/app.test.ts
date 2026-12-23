/** `defineApp`: one value with every job, workflow and event. Its types are checked in `type-tests/misuse`. */
import { describe, expect, expectTypeOf, test } from "bun:test";
import { z } from "zod";
import type { AnyJob } from "../../src/index";
import {
  defineApp,
  defineEvent,
  defineJob,
  defineWorkflow,
} from "../../src/index";

const input = z.object({ id: z.string() });
const job = defineJob({ slug: "a", input }, () => 1);
const flow = defineWorkflow({ slug: "a", input }, () => 2);
const event = defineEvent("day-closed", input);

const refused = (lists: unknown): unknown => {
  try {
    defineApp(lists as never);
  } catch (error) {
    return error;
  }
  return undefined;
};

describe("defineApp", () => {
  test("keeps its lists, and gives an empty one for each that was left out", () => {
    const app = defineApp({ jobs: [job], workflows: [flow], events: [event] });
    expect(app.jobs[0]).toBe(job);
    expect(app.workflows[0]).toBe(flow);
    expect(app.events[0]).toBe(event);
    expectTypeOf(app.jobs[0].slug).toEqualTypeOf<"a">();
    const empty = defineApp({});
    expect(empty).toEqual({ jobs: [], workflows: [], events: [] });
    expectTypeOf(empty.jobs).toEqualTypeOf<readonly []>();
  });

  test("a job and a workflow may have one slug: Strait keeps them apart", () => {
    expect(() => defineApp({ jobs: [job], workflows: [flow] })).not.toThrow();
  });

  test("two of one kind with one slug or key are refused, also in a list the types cannot read", () => {
    const list: readonly AnyJob[] = [job, job];
    expect(refused({ jobs: list })).toMatchObject({
      code: "strait.invalid_config",
      field: "jobs",
      message: expect.stringContaining('the slug "a"'),
    });
    expect(refused({ workflows: [flow, flow] })).toMatchObject({
      field: "workflows",
    });
    expect(refused({ events: [event, event] })).toMatchObject({
      field: "events",
      message: expect.stringContaining('the key "day-closed"'),
    });
  });
});
