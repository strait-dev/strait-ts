/**
 * The app of the browser test (`test/browser/react.test.ts` at the root). Its server gives the definitions to
 * `createBrowserRoute()`; its page takes only the type.
 */
import { defineApp, defineError, defineJob } from "@strait/ts";
import { z } from "zod";

/** Text of the code of the job. The test looks for it in the page, where it must not be. */
export const JOB_CODE = "only_in_the_code_of_the_job";
/** Text of a schema. The test looks for it in the page, where it must not be. */
export const SCHEMA_TEXT = "only_in_the_schema_of_the_job";

const Declined = defineError("card_declined", {
  data: z.object({ last4: z.string() }),
});

export const checkout = defineJob(
  {
    slug: "checkout",
    input: z.object({ sku: z.string().min(1, SCHEMA_TEXT) }),
    output: z.object({ total: z.number() }),
    errors: [Declined],
  },
  () => ({ total: JOB_CODE.length })
);

export const payroll = defineJob(
  { slug: "payroll", input: z.object({ sku: z.string() }) },
  () => null
);

export const app = defineApp({ jobs: [checkout, payroll] });
export type App = typeof app;
