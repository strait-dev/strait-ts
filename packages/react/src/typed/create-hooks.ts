import type { AnyApp, RunStatus, StraitError } from "@strait/ts";
import { isRunEnded } from "@strait/ts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useRef, useState } from "react";

// Built into this package, so the hooks and the route cannot drift.
import type { RunWire, TextWire } from "../../../../src/browser-route/wire";
import { pathProblem } from "../../../../src/client/path-value";
import { renamedOption } from "../../../../src/renamed";
import { asStraitError, hookError } from "../errors";
import { useChunks } from "../sse/use-chunks";
import { useFetchSSE } from "../sse/use-fetch-sse";
import type { UseLLMStreamResult } from "../sse/use-llm-stream";
import type { Route, RouteHeaders } from "./route";
import {
  isRunWire,
  readUrl,
  routeError,
  sendTrigger,
  streamProblem,
} from "./route";
import type {
  AppRun,
  DefinitionIn,
  RunStatusOf,
  SlugIn,
  TriggeredRun,
  TriggerJobResult,
  TriggerOf,
  UseRunStatusResult,
  UseTriggerResult,
} from "./types";

/**
 * The options of {@link createHooks}.
 *
 * @example
 * ```ts
 * import type { CreateHooksOptions } from "@strait/react";
 *
 * declare const getToken: () => Promise<string>;
 * const options: CreateHooksOptions = {
 *   url: "https://api.example.com/strait",
 *   headers: async () => ({ authorization: `Bearer ${await getToken()}` }),
 * };
 * ```
 */
export type CreateHooksOptions = {
  /**
   * Headers of each request, such as the session token of your user, or a function that gives them at each request.
   * Left out, the browser sends the cookies of your app when the route is on its origin. Never a Strait API key.
   */
  readonly headers?: RouteHeaders;
  /** Where your server mounts `createBrowserRoute()`. Default: `"/api/strait/browser"`. */
  readonly url?: string;
};

/**
 * The hooks of an app, made by {@link createHooks}.
 *
 * @example
 * ```ts
 * import { type AppHooks, createHooks } from "@strait/react";
 * import type { App } from "./app";
 *
 * export const hooks: AppHooks<App> = createHooks<App>();
 * ```
 */
export type AppHooks<A extends AnyApp> = {
  /**
   * The text that the code of a run sends while it runs, such as the tokens of a model. It is not stored: the hook
   * shows what was sent while it was open. `null` for the id follows nothing.
   *
   * @example
   * ```tsx
   * import { createHooks } from "@strait/react";
   * import type { App } from "./app";
   *
   * const { useLLMStream } = createHooks<App>();
   *
   * export const Answer = ({ runId }: { readonly runId: string }) => {
   *   const { text, isDone } = useLLMStream("summarize", runId);
   *   return <pre>{isDone ? text : `${text}...`}</pre>;
   * };
   * ```
   */
  readonly useLLMStream: (
    slug: SlugIn<A>,
    runId: string | null,
    options?: { readonly streamId?: string }
  ) => UseLLMStreamResult;
  /**
   * Follows a run live until it has ended: its status, then `run.output` or `run.error`. It connects again after a drop
   * and then shows the run as it is. `null` for the id follows nothing.
   *
   * @example
   * ```tsx
   * import { createHooks } from "@strait/react";
   * import type { App } from "./app";
   *
   * const { useRunStatus } = createHooks<App>();
   *
   * export const Summary = ({ runId }: { readonly runId: string }) => {
   *   const { run, error } = useRunStatus("summarize", runId);
   *   return <p>{run?.output?.summary ?? run?.error?.message ?? error?.message ?? run?.status}</p>;
   * };
   * ```
   */
  readonly useRunStatus: <Slug extends SlugIn<A>>(
    slug: Slug,
    runId: string | null
  ) => RunStatusOf<DefinitionIn<A, Slug>>;
  /**
   * Starts a job or a workflow and follows its run live.
   *
   * @example
   * ```tsx
   * import { createHooks } from "@strait/react";
   * import type { App } from "./app";
   *
   * const { useTrigger } = createHooks<App>();
   *
   * export const Summarize = ({ text }: { readonly text: string }) => {
   *   const { trigger, run, isLoading } = useTrigger("summarize");
   *   return (
   *     <button disabled={isLoading} onClick={() => trigger({ text })} type="button">
   *       {run?.output?.summary ?? run?.status ?? "Summarize"}
   *     </button>
   *   );
   * };
   * ```
   */
  readonly useTrigger: <Slug extends SlugIn<A>>(
    slug: Slug
  ) => TriggerOf<DefinitionIn<A, Slug>>;
  /**
   * Starts any job or workflow of the app and follows nothing, as a mutation of TanStack Query. It needs a
   * `QueryClientProvider`, which {@link StraitProvider} has.
   *
   * @example
   * ```tsx
   * import { createHooks } from "@strait/react";
   * import type { App } from "./app";
   *
   * const { useTriggerJob } = createHooks<App>();
   *
   * export const Later = ({ text }: { readonly text: string }) => {
   *   const { mutate, data } = useTriggerJob();
   *   return (
   *     <button onClick={() => mutate({ job: "summarize", input: { text } })} type="button">
   *       {data?.id ?? "Summarize later"}
   *     </button>
   *   );
   * };
   * ```
   */
  readonly useTriggerJob: () => TriggerJobResult<A>;
};

/** The mistake the compiler names when the hooks have no app type. @internal */
// biome-ignore lint/suspicious/noEmptyInterface: hooks with no app have nothing to give.
export interface GiveCreateHooksTheTypeOfYourApp {}

/** The hooks of an app, or the mistake by its name. @internal */
export type HooksOf<A extends AnyApp | undefined> = [A] extends [AnyApp]
  ? AppHooks<A>
  : GiveCreateHooksTheTypeOfYourApp;

const invalidOption = (field: string, what: string): StraitError =>
  hookError("strait.invalid_config", what, { field });

/** The address of the route, checked: an option that is wrong would show as a request that fails, much later. */
const routeOf = (options: CreateHooksOptions): Route => {
  if ("apiKey" in options) {
    throw invalidOption(
      "apiKey",
      "createHooks takes no API key, because every visitor of a page can read it. Give it to createBrowserRoute() on your server"
    );
  }
  const { headers, url = "/api/strait/browser" } = options;
  if (typeof url !== "string" || url === "") {
    throw invalidOption(
      "url",
      "createHooks needs url to be the address of your browser route, such as /api/strait/browser"
    );
  }
  return { url, headers };
};

/** The address to follow, or why there is none. `null` for an id follows nothing. */
const useRead = (
  route: Route,
  slug: string,
  runId: string | null,
  text?: string
) =>
  useMemo((): {
    readonly error: StraitError | null;
    readonly url: string | null;
  } => {
    if (runId === null) {
      return { url: null, error: null };
    }
    // The hook of 0.7 took the id alone, and an id from a URL may be anything.
    const problem =
      typeof runId === "string" ? pathProblem(runId) : "is not a text";
    return problem === undefined
      ? { url: readUrl(route, slug, runId, text), error: null }
      : {
          url: null,
          error: hookError(
            "strait.invalid_input",
            `The hook takes the slug and then the run id, which ${problem}`,
            { field: "runId" }
          ),
        };
  }, [route, slug, runId, text]);

const viewOf = ({
  attempt,
  error,
  id,
  output,
  status,
}: RunWire): AppRun<unknown, string> => ({
  id,
  attempt,
  output,
  error: error ?? null,
  status: status as RunStatus,
});

const useRunOf = (
  route: Route,
  slug: string,
  runId: string | null
): UseRunStatusResult<unknown, string> => {
  const read = useRead(route, slug, runId);
  const { connection, data, error } = useFetchSSE<unknown>(read.url, {
    headers: route.headers,
    readFailure: routeError,
    checkOpen: streamProblem,
    isLast: (last) => isRunWire(last) && isRunEnded(viewOf(last).status),
  });
  // What is kept may still be the run before this one.
  const run = useMemo(
    () => (isRunWire(data) && data.id === runId ? viewOf(data) : null),
    [data, runId]
  );
  const problem = read.error ?? error;
  return {
    run,
    connection: read.error === null ? connection : "error",
    error: problem,
    isLoading: runId !== null && run === null && problem === null,
  };
};

const useTriggerOf = (
  route: Route,
  slug: string
): UseTriggerResult<unknown, unknown, string> => {
  const [state, setState] = useState<{
    readonly error: StraitError | null;
    readonly isLoading: boolean;
    readonly runId: string | null;
  }>({ error: null, isLoading: false, runId: null });
  const last = useRef(0);

  const trigger = useCallback(
    (input: unknown): void => {
      last.current += 1;
      const mine = last.current;
      setState((before) => ({ ...before, error: null, isLoading: true }));
      const settle = (next: {
        readonly error?: StraitError;
        readonly runId?: string;
      }) => {
        // The last trigger wins: an answer that comes late belongs to an older one.
        if (last.current === mine) {
          setState((before) => ({
            runId: next.runId ?? before.runId,
            error: next.error ?? null,
            isLoading: false,
          }));
        }
      };
      sendTrigger(route, { slug, input }).then(
        ({ id }) => settle({ runId: id }),
        (cause: unknown) => settle({ error: asStraitError(cause) })
      );
    },
    [route, slug]
  );

  const { connection, error, run } = useRunOf(route, slug, state.runId);
  return {
    trigger,
    run,
    connection,
    runId: state.runId,
    isLoading: state.isLoading,
    error: state.error ?? error,
  };
};

/** Refuses the names of 0.7, which would start a run without its input. */
const checkVariables = (variables: object): void => {
  const renamed = renamedOption("triggerJob", variables, "useTriggerJob");
  if (renamed !== undefined) {
    throw hookError("strait.invalid_input", `${renamed.what}. ${renamed.fix}`, {
      field: renamed.old,
    });
  }
  if ("idempotencyKey" in variables) {
    throw hookError(
      "strait.invalid_input",
      "useTriggerJob takes no idempotencyKey since 0.8: a browser must not choose it. Trigger on your server to set one",
      { field: "idempotencyKey" }
    );
  }
};

const useTriggerJobOf = (route: Route) => {
  const queryClient = useQueryClient();
  return useMutation<
    TriggeredRun,
    StraitError,
    { readonly input: unknown; readonly job: string }
  >({
    mutationFn: async (variables) => {
      checkVariables(variables);
      return await sendTrigger(route, {
        slug: variables.job,
        input: variables.input,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["strait", "runs"] });
    },
  });
};

const useTextOf = (
  route: Route,
  slug: string,
  runId: string | null,
  options: { readonly streamId?: string } | undefined
): UseLLMStreamResult => {
  const streamId = options?.streamId ?? "default";
  const read = useRead(route, slug, runId, streamId);
  const { add, chunks, isDone, text } = useChunks(read.url);
  const { connection, error } = useFetchSSE<unknown>(read.url, {
    headers: route.headers,
    readFailure: routeError,
    checkOpen: streamProblem,
    onMessage: (data) => add(data as TextWire),
    isLast: (data) => (data as TextWire).done === true,
  });
  return {
    text,
    chunks,
    isDone,
    connection: read.error === null ? connection : "error",
    error: read.error ?? error,
  };
};

/**
 * Makes the typed hooks of an app from its type alone: no code of a job and no schema comes into the page. A slug the
 * app does not have, an input that does not fit and a misspelled field of an output do not compile.
 *
 * The hooks call the route of your server that `createBrowserRoute()` of `@strait/ts/browser-route` makes, which holds
 * the API key and decides who may do what. Call this once, outside your components. Only `useTriggerJob` needs a
 * provider.
 *
 * It throws a `StraitError` with code `strait.invalid_config` when an option is wrong.
 *
 * @example
 * ```tsx
 * import { createHooks } from "@strait/react";
 * import type { App } from "./app";
 *
 * const { useTrigger } = createHooks<App>();
 *
 * export const Welcome = ({ userId }: { readonly userId: string }) => {
 *   const { trigger, run, error } = useTrigger("send-welcome-email");
 *   return (
 *     <button onClick={() => trigger({ userId })} type="button">
 *       {error?.message ?? run?.status ?? "Send the welcome email"}
 *     </button>
 *   );
 * };
 * ```
 */
export const createHooks = <A extends AnyApp | undefined = undefined>(
  options: CreateHooksOptions = {}
): HooksOf<A> => {
  const route = routeOf(options);
  const hooks = {
    useLLMStream: (
      slug: string,
      runId: string | null,
      more?: { readonly streamId?: string }
    ) => useTextOf(route, slug, runId, more),
    useRunStatus: (slug: string, runId: string | null) =>
      useRunOf(route, slug, runId),
    useTrigger: (slug: string) => useTriggerOf(route, slug),
    useTriggerJob: () => useTriggerJobOf(route),
  };
  // The types are those of the app; at run time a slug is a text the route checks.
  return hooks as unknown as HooksOf<A>;
};
