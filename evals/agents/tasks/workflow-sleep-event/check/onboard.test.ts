import { expect, test } from "bun:test";
import { testWorkflow } from "@strait/ts/testing";
import { onboardUser } from "../src/workflows";

const start = () => testWorkflow(onboardUser as never, { input: { userId: "u_1" } } as never) as ReturnType<typeof testWorkflow>;

test("the workflow is named onboard-user", () => {
  expect((onboardUser as { name: string }).name).toBe("onboard-user");
});

test("a user who verifies after the day of sleep is verified", async () => {
  const run = start();
  expect((await run.drive()).status).toBe("waiting");
  const afterSleep = await run.advance("1d");
  expect(afterSleep.status).toBe("waiting");
  expect(afterSleep.waits.some((wait) => wait.kind === "event" && wait.event === "user.verified")).toBe(true);
  const done = await run.sendEvent("user.verified", { userId: "u_1" });
  expect(done.status).toBe("completed");
  expect(done.output).toEqual({ status: "verified", accountId: "acc_u_1" });
  expect(run.journal().some((row) => row.name === "send-reminder")).toBe(false);
});

test("a user who never verifies gets a reminder after three days", async () => {
  const run = start();
  await run.drive();
  await run.advance("1d");
  const before = await run.advance("2d");
  expect(before.status).toBe("waiting");
  const done = await run.advance("1d");
  expect(done.status).toBe("completed");
  expect(done.output).toEqual({ status: "reminded", accountId: "acc_u_1" });
  const names = run.journal().map((row) => row.name);
  expect(names).toContain("create-account");
  expect(names).toContain("send-reminder");
});

test("the account is created once, however often the workflow is called", async () => {
  const run = start();
  await run.drive();
  await run.advance("1d");
  await run.advance("3d");
  expect(run.journal().filter((row) => row.name === "create-account")).toHaveLength(1);
});
