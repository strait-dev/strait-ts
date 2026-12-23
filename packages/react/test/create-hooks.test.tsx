/**
 * The typed hooks against a route that is scripted, request by request. The hooks against the real route, in a real
 * browser, are in `test/browser/react.test.ts` at the root.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { AnyApp, defineApp, Job, StraitError } from "@strait/ts";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";

import type { CreateHooksOptions } from "../src/index";
import { createHooks } from "../src/index";
import { makeWrapper } from "./helpers";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

interface Sent {
  readonly body: unknown;
  readonly headers: Headers;
  readonly method: string;
  readonly signal: AbortSignal | undefined;
  readonly url: string;
}

/** A stream of the route that the test writes to. */
const makeRead = () => {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start: (given) => {
      controller = given;
    },
  });
  return {
    response: new Response(body, {
      headers: { "content-type": "text/event-stream" },
    }),
    send: (data: unknown) =>
      act(async () => {
        controller?.enqueue(
          encoder.encode(`data: ${JSON.stringify(data)}\n\n`)
        );
        await Promise.resolve();
      }),
    end: () => controller?.close(),
    drop: () => controller?.error(new TypeError("network error")),
  };
};

/** Answers each request with the next of these, and keeps what was sent. */
const script = (
  ...answers: readonly (() => Promise<Response> | Response)[]
) => {
  const sent: Sent[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const answer = answers[sent.length];
    sent.push({
      url,
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      signal: init.signal ?? undefined,
    });
    if (answer === undefined) {
      throw new Error(`request ${sent.length} was not expected`);
    }
    return await answer();
  }) as typeof fetch;
  return sent;
};

const started = (id: string) => () => Response.json({ id }, { status: 201 });
const refused = (status: number, code: string, message: string) => () =>
  Response.json({ error: { code, message } }, { status });

type Receipt = Job<
  "send-receipt",
  { readonly orderId: string },
  { readonly receiptId: string },
  readonly [],
  { readonly receiptId: string },
  "always"
>;
type ShopApp = ReturnType<typeof defineApp<readonly [Receipt]>>;

const setup = (options?: CreateHooksOptions) => createHooks<ShopApp>(options);
const INPUT = { orderId: "o_1" };

describe("useTrigger", () => {
  test("sends the slug and the input once, then follows the run to its output", async () => {
    const read = makeRead();
    const sent = script(started("run_1"), () => read.response);
    const { useTrigger } = setup();
    const { result } = renderHook(() => useTrigger("send-receipt"));
    expect(result.current).toMatchObject({
      run: null,
      runId: null,
      connection: "idle",
      isLoading: false,
      error: null,
    });

    act(() => result.current.trigger(INPUT));
    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.connection).toBe("connected"));
    expect(result.current).toMatchObject({ runId: "run_1", isLoading: false });

    await read.send({ id: "run_1", status: "running", attempt: 1 });
    await waitFor(() => expect(result.current.run?.status).toBe("running"));
    await read.send({
      id: "run_1",
      status: "completed",
      attempt: 1,
      output: { receiptId: "r_1" },
    });
    await waitFor(() => expect(result.current.connection).toBe("closed"));
    expect(result.current.run).toEqual({
      id: "run_1",
      status: "completed",
      attempt: 1,
      output: { receiptId: "r_1" },
      error: null,
    });

    expect(
      sent.map(({ body, method, url }) => ({ body, method, url }))
    ).toEqual([
      {
        method: "POST",
        url: "/api/strait/browser",
        body: { slug: "send-receipt", input: INPUT },
      },
      {
        method: "GET",
        url: "/api/strait/browser?slug=send-receipt&run=run_1",
        body: undefined,
      },
    ]);
    // An ended run is not asked for again.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent).toHaveLength(2);
    expect(sent[1]?.signal?.aborted).toBe(true);
  });

  test("shows the refusal of the route, and sends nothing again", async () => {
    const sent = script(refused(403, "forbidden", "You may not do this."));
    const { useTrigger } = setup();
    const { result } = renderHook(() => useTrigger("send-receipt"));
    act(() => result.current.trigger(INPUT));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.error).toMatchObject({
      code: "forbidden",
      status: 403,
      message: "You may not do this.",
    });
    expect(result.current).toMatchObject({ isLoading: false, runId: null });
    expect(sent).toHaveLength(1);
  });

  test.each<[string, () => Response, string]>([
    [
      "a page of the app",
      () =>
        new Response("<!doctype html>", {
          headers: { "content-type": "text/html" },
        }),
      "Mount createBrowserRoute()",
    ],
    [
      "a 404 of the framework",
      () => new Response("Not found", { status: 404 }),
      "Mount createBrowserRoute()",
    ],
  ])("says that the route is not there after %s", async (_, answer, text) => {
    script(answer);
    const { useTrigger } = setup();
    const { result } = renderHook(() => useTrigger("send-receipt"));
    act(() => result.current.trigger(INPUT));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.error?.code).toBe("strait.http_status");
    expect(result.current.error?.message).toContain(text);
  });

  test("a trigger whose answer was lost is not sent again", async () => {
    const sent = script(() => Promise.reject(new TypeError("network error")));
    const { useTrigger } = setup();
    const { result } = renderHook(() => useTrigger("send-receipt"));
    act(() => result.current.trigger(INPUT));
    await waitFor(() =>
      expect(result.current.error?.code).toBe("strait.transport")
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent).toHaveLength(1);
  });

  test("the last trigger wins, also when the answer of an older one comes later", async () => {
    let answerFirst: (response: Response) => void = () => undefined;
    const sent = script(
      () =>
        new Promise<Response>((resolve) => {
          answerFirst = resolve;
        }),
      started("run_2"),
      () => makeRead().response
    );
    const { useTrigger } = setup();
    const { result } = renderHook(() => useTrigger("send-receipt"));
    act(() => result.current.trigger(INPUT));
    act(() => result.current.trigger({ orderId: "o_2" }));
    await waitFor(() => expect(result.current.runId).toBe("run_2"));
    await act(async () => {
      answerFirst(started("run_1")());
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(result.current).toMatchObject({ runId: "run_2", isLoading: false });
    expect(sent).toHaveLength(3);
  });
});

describe("useRunStatus", () => {
  test("follows nothing for null", () => {
    const sent = script();
    const { useRunStatus } = setup();
    const { result } = renderHook(() => useRunStatus("send-receipt", null));
    expect(result.current).toEqual({
      run: null,
      connection: "idle",
      isLoading: false,
      error: null,
    });
    expect(sent).toEqual([]);
  });

  test("shows why the run failed in run.error, and no error of the read", async () => {
    const read = makeRead();
    script(() => read.response);
    const { useRunStatus } = setup();
    const { result } = renderHook(() => useRunStatus("send-receipt", "run_1"));
    expect(result.current.isLoading).toBe(true);
    const error = {
      type: "card_declined",
      message: "declined",
      data: { n: 1 },
    };
    await read.send({ id: "run_1", status: "failed", error });
    await waitFor(() => expect(result.current.connection).toBe("closed"));
    expect(result.current.run?.error as unknown).toEqual(error);
    expect(result.current).toMatchObject({ error: null, isLoading: false });
  });

  test("opens again after a drop with fresh headers, and keeps what it showed", async () => {
    const first = makeRead();
    const second = makeRead();
    const sent = script(
      () => first.response,
      () => second.response
    );
    let token = 0;
    const { useRunStatus } = setup({
      url: "https://api.example.com/strait?v=1",
      headers: () => {
        token += 1;
        return Promise.resolve({ authorization: `Bearer t${token}` });
      },
    });
    const { result } = renderHook(() => useRunStatus("send-receipt", "run_1"));
    await waitFor(() => expect(result.current.connection).toBe("connected"));
    await first.send({ id: "run_1", status: "running" });
    await waitFor(() => expect(result.current.run?.status).toBe("running"));
    act(() => first.drop());
    await waitFor(() => expect(result.current.connection).toBe("reconnecting"));
    expect(result.current.run?.status).toBe("running");
    await waitFor(() => expect(result.current.connection).toBe("connected"), {
      timeout: 3000,
    });
    expect(result.current.error).toBeNull();
    await second.send({ id: "run_1", status: "completed", output: null });
    await waitFor(() => expect(result.current.run?.status).toBe("completed"));
    expect(sent.map(({ headers }) => headers.get("authorization"))).toEqual([
      "Bearer t1",
      "Bearer t2",
    ]);
    expect(sent[0]?.url).toBe(
      "https://api.example.com/strait?v=1&slug=send-receipt&run=run_1"
    );
  });

  test("a run that may not be read is not asked for again, and another run starts clean", async () => {
    const read = makeRead();
    const sent = script(
      refused(404, "not_found", "There is no such run."),
      () => read.response
    );
    const { useRunStatus } = setup();
    const { rerender, result } = renderHook(
      ({ id }) => useRunStatus("send-receipt", id),
      { initialProps: { id: "run_1" } }
    );
    await waitFor(() => expect(result.current.error?.code).toBe("not_found"));
    expect(result.current).toMatchObject({
      connection: "error",
      isLoading: false,
    });
    expect(sent).toHaveLength(1);
    rerender({ id: "run_2" });
    await waitFor(() => expect(result.current.connection).toBe("connected"));
    expect(result.current).toMatchObject({ error: null, isLoading: true });
    await read.send({ id: "run_2", status: "queued" });
    await waitFor(() => expect(result.current.run?.id).toBe("run_2"));
    rerender({ id: "run_3" });
    // The run before is never shown as this one.
    expect(result.current.run).toBeNull();
  });

  test("the call of 0.7, with the id alone, says what to pass and asks nothing", () => {
    const sent = script();
    const { useRunStatus } = setup();
    const old = useRunStatus as unknown as (runId: string) => {
      readonly error: StraitError | null;
    };
    const { result } = renderHook(() => old("run_1"));
    expect(result.current.error).toMatchObject({
      code: "strait.invalid_input",
      field: "runId",
      message: expect.stringContaining("the slug and then the run id"),
    });
    expect(sent).toEqual([]);
  });
});

describe("useLLMStream", () => {
  test("joins the chunks of one stream until it is done", async () => {
    const read = makeRead();
    const sent = script(() => read.response);
    const { useLLMStream } = setup();
    const { result } = renderHook(() =>
      useLLMStream("send-receipt", "run_1", { streamId: "answer" })
    );
    await waitFor(() => expect(result.current.connection).toBe("connected"));
    await read.send({ chunk: "Hel" });
    await read.send({ chunk: "lo", done: true });
    await waitFor(() => expect(result.current.isDone).toBe(true));
    expect(result.current).toMatchObject({
      text: "Hello",
      chunks: ["Hel", "lo"],
      connection: "closed",
      error: null,
    });
    expect(sent[0]?.url).toBe(
      "/api/strait/browser?slug=send-receipt&run=run_1&text=answer"
    );
  });

  test("is closed when the run has ended", async () => {
    const sent = script(() => new Response(null, { status: 204 }));
    const { useLLMStream } = setup();
    const { result } = renderHook(() => useLLMStream("send-receipt", "run_1"));
    await waitFor(() => expect(result.current.connection).toBe("closed"));
    expect(result.current).toMatchObject({ text: "", error: null });
    expect(sent).toHaveLength(1);
  });
});

describe("useTriggerJob", () => {
  test("starts any job of the app, and the lists of runs are read again", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["strait", "runs"], []);
    const sent = script(started("run_7"));
    const { useTriggerJob } = setup();
    const { result } = renderHook(() => useTriggerJob(), {
      wrapper: makeWrapper({ queryClient }),
    });
    act(() => result.current.mutate({ job: "send-receipt", input: INPUT }));
    await waitFor(() => expect(result.current.data).toEqual({ id: "run_7" }));
    expect(sent[0]?.body).toEqual({ slug: "send-receipt", input: INPUT });
    expect(queryClient.getQueryState(["strait", "runs"])?.isInvalidated).toBe(
      true
    );
  });

  test.each([
    [{ jobId: "send-receipt" }, "it is job now"],
    [{ job: "send-receipt", payload: INPUT }, "it is input now"],
    [
      { job: "send-receipt", input: INPUT, idempotencyKey: "k" },
      "takes no idempotencyKey",
    ],
  ])("refuses the old %j, and starts nothing", async (variables, text) => {
    const sent = script();
    const { useTriggerJob } = setup();
    const { result } = renderHook(() => useTriggerJob(), {
      wrapper: makeWrapper(),
    });
    act(() => result.current.mutate(variables as never));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.error?.code).toBe("strait.invalid_input");
    expect(result.current.error?.message).toContain(text);
    expect(sent).toEqual([]);
  });
});

describe("createHooks", () => {
  test.each([
    [{ apiKey: "sk_live_do_not_print_me" }, "apiKey"],
    [{ url: "" }, "url"],
    [{ url: 1 }, "url"],
  ])("refuses %j", (options, field) => {
    const make = () => createHooks<AnyApp>(options as CreateHooksOptions);
    expect(make).toThrow(
      expect.objectContaining({ code: "strait.invalid_config", field })
    );
    expect(make).not.toThrow("do_not_print_me");
  });
});
