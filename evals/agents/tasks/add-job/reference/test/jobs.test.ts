import { expect, test } from "bun:test";
import { testJob } from "@strait/ts/testing";
import { sendWelcomeEmail } from "../src/jobs";

test("sends the email", async () => {
  expect(await testJob(sendWelcomeEmail, { userId: "u_1", email: "ada@example.com" })).toMatchObject({
    status: "completed",
    output: { sent: true, email: "ada@example.com" },
  });
});

test("an email without @ is a declared error", async () => {
  expect(await testJob(sendWelcomeEmail, { userId: "u_1", email: "nope" })).toMatchObject({
    status: "failed",
    error: { type: "invalid_email", retry: false },
  });
});
