import { defineEvent, defineWorkflow } from "@strait/ts";
import { Schema } from "effect";

export const verified = defineEvent("user.{userId}.verified", Schema.Struct({ at: Schema.String }));

export const onboardUser = defineWorkflow(
  { slug: "onboard-user", input: Schema.Struct({ userId: Schema.String }) },
  async ({ userId }, step) => {
    const { accountId } = await step.run("create-account", () => ({ accountId: `acc_${userId}` }));
    await step.sleep("wait-a-day", "1d");
    const event = await step.waitForEvent("verified", verified({ userId }), { timeout: "3d" });
    if (event !== null) {
      return { status: "verified", accountId };
    }
    await step.run("send-reminder", () => ({ sent: true }));
    return { status: "reminded", accountId };
  }
);
