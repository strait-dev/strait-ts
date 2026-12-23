import type { App } from "@shop/jobs";
import { createHooks } from "@strait/react";

/** The hooks of the shop. The page has the type of the app, and no job and no schema of it. */
export const { useLLMStream, useRunStatus, useTrigger, useTriggerJob } =
  createHooks<App>();
