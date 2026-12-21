import { defineWorkflow } from "@strait/ts";

export const onboardUser = defineWorkflow({ name: "onboard-user" }, async (input: { userId: string }, step) => {
  const { accountId } = await step.run("create-account", () => ({ accountId: `acc_${input.userId}` }));
  await step.sleep("wait-a-day", "1d");
  const verified = await step.waitForEvent("verified", { event: "user.verified", timeout: "3d" });
  if (verified !== null) {
    return { status: "verified", accountId };
  }
  await step.run("send-reminder", () => ({ sent: true }));
  return { status: "reminded", accountId };
});
