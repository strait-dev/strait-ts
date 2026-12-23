/**
 * A step of CI in a process of its own: `runCheckDeploy` against the API at `STRAIT_API_URL`, with one workflow whose
 * code does what `CODE` names. `node.test.ts` starts it.
 */
import { createClient, defineApp, defineWorkflow } from "../../src/index";
import { runCheckDeploy } from "../../src/node/index";

const flow = defineWorkflow({ slug: "flow" }, async (_input: unknown, step) => {
  switch (process.env.CODE) {
    case "loop":
      while (true) {
        // never gives the thread back
      }
    case "microtasks":
      while (true) {
        // biome-ignore lint/performance/noAwaitInLoops: starves every timer of the process
        await Promise.resolve();
      }
    case "exit":
      return process.exit(0);
    case "late-exit":
      setTimeout(() => process.exit(0), 2500);
      break;
    case "hang":
      await new Promise(() => undefined);
      break;
    default:
      break;
  }
  return step.run("a", () => {
    process.stdout.write("A STEP RAN\n");
  });
});

await runCheckDeploy(createClient(), defineApp({ workflows: [flow] }), {
  timeout: 2000,
  unchecked: process.env.UNCHECKED === "warn" ? "warn" : undefined,
});
process.stdout.write("CHECKED\n");
if (process.env.CODE !== "late-exit") {
  process.exit();
}
