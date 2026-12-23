/**
 * The browser side of the route of `createBrowserRoute()`: what a request to it looks like, and how its answers are
 * read. Both sides are built from `src/browser-route/wire.ts`.
 */
import { StraitError } from "@strait/ts";

// Built into this package, so the hooks and the route cannot drift.
import type {
  RunWire,
  TriggerAnswer,
  TriggerBody,
} from "../../../../src/browser-route/wire";
import { Query } from "../../../../src/browser-route/wire";
import { hookError, streamError } from "../errors";

/** Headers of each request to the route, or a function that gives them at each request. */
export type RouteHeaders =
  | Readonly<Record<string, string>>
  | (() =>
      | Readonly<Record<string, string>>
      | Promise<Readonly<Record<string, string>>>);

/** Where the route is. */
export type Route = {
  readonly headers: RouteHeaders | undefined;
  readonly url: string;
};

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

const jsonOf = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    // Read as an answer that is not of the route.
  }
};

/** What an answer that the route did not write means: the path is wrong, or a proxy answered. */
const notTheRoute = ({ status }: Response): StraitError =>
  hookError(
    "strait.http_status",
    `The browser route answered ${status} with something that is not of Strait. Mount createBrowserRoute() of @strait/ts/browser-route at the url of createHooks()`,
    { status }
  );

/** The error of an answer that is no success. The route writes a code and a message that a page may show. */
export const routeError = async (response: Response): Promise<StraitError> => {
  const body = await jsonOf(response);
  const error = isObject(body) ? body.error : undefined;
  if (
    !(
      isObject(error) &&
      typeof error.code === "string" &&
      typeof error.message === "string"
    )
  ) {
    return notTheRoute(response);
  }
  return new StraitError({
    code: error.code,
    message: error.message,
    status: response.status,
  });
};

/** The error of an answer that is not an event stream, such as the page an app gives for every unknown path. */
export const streamProblem = (response: Response): StraitError | undefined =>
  response.headers.get("content-type")?.startsWith("text/event-stream") === true
    ? undefined
    : notTheRoute(response);

/** The headers of one request. */
export const headersOf = async (
  headers: RouteHeaders | undefined
): Promise<Readonly<Record<string, string>> | undefined> =>
  typeof headers === "function" ? await headers() : headers;

/** The address of a read: the run, or one of its texts. */
export const readUrl = (
  { url }: Route,
  slug: string,
  runId: string,
  text?: string
): string => {
  const query = new URLSearchParams({
    [Query.slug]: slug,
    [Query.run]: runId,
    ...(text === undefined ? {} : { [Query.text]: text }),
  });
  return `${url}${url.includes("?") ? "&" : "?"}${query}`;
};

/** Sends a trigger once. It rejects with a {@link StraitError} only. */
export const sendTrigger = async (
  route: Route,
  body: TriggerBody
): Promise<TriggerAnswer> => {
  let headers: Readonly<Record<string, string>> | undefined;
  let response: Response;
  try {
    headers = await headersOf(route.headers);
    response = await fetch(route.url, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw streamError(error, headers, "The trigger failed");
  }
  if (!response.ok) {
    throw await routeError(response);
  }
  const answer = await jsonOf(response);
  if (!(isObject(answer) && typeof answer.id === "string")) {
    throw notTheRoute(response);
  }
  return { id: answer.id };
};

/** Whether the data of an event is a run. */
export const isRunWire = (data: unknown): data is RunWire =>
  isObject(data) && typeof data.id === "string" && "status" in data;
