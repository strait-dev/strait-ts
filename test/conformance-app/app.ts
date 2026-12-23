/**
 * The conformance app as values: its jobs, its workflows for one code version, the `serve()` handler and the worker
 * options. `main.ts` starts it; `app.test.ts` drives the same values with no server.
 */
import type { AnyWorkflow } from "@strait/ts";
import { serve } from "@strait/ts/serve";
import type { CodeVersion, Config } from "./config";
import { SERVE_PATH } from "./config";
import { jobs } from "./jobs";
import type { OnSaved } from "./workflows";
import { childFlow, makeFlow } from "./workflows";
import { childFlowEffect, makeFlowEffect } from "./workflows-effect";

/** The workflows of one code version: both flavors of the flow and of its child. */
export const workflowsFor = (
  codeVersion: CodeVersion,
  onSaved: OnSaved
): readonly AnyWorkflow[] => [
  makeFlow(codeVersion, onSaved),
  makeFlowEffect(codeVersion, onSaved),
  childFlow,
  childFlowEffect,
];

/** The slugs `register` sends, in order. */
export const workflowSlugs = [
  "conformance-flow",
  "conformance-flow-effect",
  "conformance-child",
  "conformance-child-effect",
] as const;

/**
 * The crash switch: told each run step this process saved, it calls `exit` after the step named in
 * `STRAIT_CONFORMANCE_CRASH_AFTER`. A step the journal gave back was not saved by this process and never fires it.
 */
export const crashSwitch =
  (crashAfter: string | undefined, exit: (step: string) => void): OnSaved =>
  (step) => {
    if (crashAfter !== undefined && step === crashAfter) {
      exit(step);
    }
  };

/**
 * The HTTP side of the app: `POST /api/strait` is the `serve()` handler, `GET /healthz` says the app is up with its
 * mode and code version, and anything else is 404.
 */
export const makeFetch = (
  config: Config,
  onSaved: OnSaved
): ((request: Request) => Promise<Response>) => {
  const handler =
    config.mode === "serve"
      ? serve({
          jobs,
          workflows: workflowsFor(config.codeVersion, onSaved),
          signingSecret: config.signingSecret,
          apiUrl: config.apiUrl,
          codeVersion: config.codeVersion,
          url: config.publicUrl,
        })
      : undefined;
  return (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/healthz") {
      return Promise.resolve(
        Response.json({
          ok: true,
          mode: config.mode,
          codeVersion: config.codeVersion,
        })
      );
    }
    if (
      pathname === SERVE_PATH &&
      request.method === "POST" &&
      handler !== undefined
    ) {
      return handler(request);
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  };
};
