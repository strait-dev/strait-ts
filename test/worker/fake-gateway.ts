// biome-ignore-all lint/style/noExcessiveClassesPerFile: the fake stream and the test error it throws belong together
/**
 * A scripted fake gateway for worker tests. It serves `WorkerService.StreamTasks` through Connect's
 * router transport, so every message goes through the generated binary codec, and the test plays the
 * gateway's side: it reads what the worker sent, sends messages (the server's golden files of
 * `contracts/testdata/protocol/1.0` among them) and ends a stream with a gRPC status and an
 * `ErrorDetail`, as the gateway does.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonValue, MessageInitShape } from "@bufbuild/protobuf";
import { create, fromBinary, fromJson } from "@bufbuild/protobuf";
import type { Code, ConnectRouter, Transport } from "@connectrpc/connect";
import { ConnectError, createRouterTransport } from "@connectrpc/connect";
import type {
  ServerMessage,
  WorkerMessage,
} from "../../src/worker/_generated/worker/v1/worker_pb";
import {
  ErrorDetailSchema,
  ServerMessageSchema,
  WorkerMessageSchema,
  WorkerService,
} from "../../src/worker/_generated/worker/v1/worker_pb";

export const GOLDEN_DIR = join(
  import.meta.dir,
  "../../contracts/testdata/protocol/1.0"
);

/** A golden server message, decoded from its `.binpb` file. */
export const goldenServer = (name: string): ServerMessage =>
  fromBinary(
    ServerMessageSchema,
    readFileSync(join(GOLDEN_DIR, "server", `${name}.binpb`))
  );

/** A golden worker message, read from the `.json` twin of its `.binpb` file. */
export const goldenWorker = (name: string): WorkerMessage =>
  fromJson(
    WorkerMessageSchema,
    JSON.parse(
      readFileSync(join(GOLDEN_DIR, "worker", `${name}.json`), "utf8")
    ) as JsonValue
  );

/** A server message from its fields. */
export const server = (
  init: MessageInitShape<typeof ServerMessageSchema>
): ServerMessage => create(ServerMessageSchema, init);

type Case = NonNullable<WorkerMessage["payload"]["case"]>;
type Of<C extends Case> = Extract<
  WorkerMessage["payload"],
  { case: C }
>["value"];

class Inbox<T> {
  private readonly items: T[] = [];
  private readonly waiters: ((item: T) => void)[] = [];
  push(item: T): void {
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter(item);
    } else {
      this.items.push(item);
    }
  }
  take(timeoutMs: number, what: string): Promise<T> {
    const item = this.items.shift();
    if (item !== undefined) {
      return Promise.resolve(item);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        reject(new Error(`fake gateway: no ${what} within ${timeoutMs} ms`));
      }, timeoutMs);
      const waiter = (value: T) => {
        clearTimeout(timer);
        resolve(value);
      };
      this.waiters.push(waiter);
    });
  }
}

type Out =
  | { readonly kind: "message"; readonly message: ServerMessage }
  | {
      readonly kind: "end";
      readonly error?: ConnectError | undefined;
    };

/** One stream, as the gateway sees it. */
export class FakeStream {
  readonly received: WorkerMessage[] = [];
  readonly headers: Headers;
  private readonly inbox = new Inbox<WorkerMessage>();
  readonly outbox = new Inbox<Out>();
  private closedByWorker = false;
  private readonly closeWaiters: (() => void)[] = [];

  constructor(headers: Headers) {
    this.headers = headers;
  }

  /** @internal */
  receive(message: WorkerMessage): void {
    this.received.push(message);
    this.inbox.push(message);
  }

  /** @internal */
  workerEnded(): void {
    this.closedByWorker = true;
    for (const waiter of this.closeWaiters.splice(0)) {
      waiter();
    }
  }

  /** Resolves when the worker ended its side of the stream. */
  workerClosed(timeoutMs = 2000): Promise<void> {
    // biome-ignore lint/suspicious/noUnnecessaryConditions: workerEnded sets it from the stream handler
    if (this.closedByWorker) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("fake gateway: the worker did not close")),
        timeoutMs
      );
      this.closeWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** The next message of the worker of this case; messages of other cases before it are skipped. */
  async next<C extends Case>(kind: C, timeoutMs = 2000): Promise<Of<C>> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      // biome-ignore lint/performance/noAwaitInLoops: messages are taken one at a time, in order
      const message = await this.inbox.take(
        Math.max(1, deadline - Date.now()),
        kind
      );
      if (message.payload.case === kind) {
        return message.payload.value as Of<C>;
      }
    }
  }

  /** Every message of the worker of this case so far. */
  all<C extends Case>(kind: C): Of<C>[] {
    return this.received
      .filter((message) => message.payload.case === kind)
      .map((message) => message.payload.value as Of<C>);
  }

  send(message: ServerMessage): void {
    this.outbox.push({ kind: "message", message });
  }

  /** Sends `ack` and `connected` (from the golden file, or the given one). */
  connect(connected: ServerMessage = goldenServer("connected")): void {
    this.send(server({ payload: { case: "ack", value: { id: "worker" } } }));
    this.send(connected);
  }

  /** Ends the stream with `OK`, or with a status and an `ErrorDetail`. */
  end(error?: {
    readonly code: Code;
    readonly detail?: MessageInitShape<typeof ErrorDetailSchema>;
  }): void {
    this.outbox.push({
      kind: "end",
      error:
        error === undefined
          ? undefined
          : new ConnectError(
              error.detail?.message ?? "refused",
              error.code,
              undefined,
              error.detail === undefined
                ? []
                : [{ desc: ErrorDetailSchema, value: error.detail }]
            ),
    });
  }
}

export interface FakeGateway {
  /** The next stream a worker opens. */
  readonly nextStream: (timeoutMs?: number) => Promise<FakeStream>;
  /** The service of the gateway, to put it behind a real server. */
  readonly routes: (router: ConnectRouter) => void;
  readonly streams: FakeStream[];
  readonly transport: Transport;
}

export const makeFakeGateway = (): FakeGateway => {
  const streams: FakeStream[] = [];
  const opened = new Inbox<FakeStream>();
  const routes = (router: ConnectRouter) => {
    router.service(WorkerService, {
      async *streamTasks(requests, context) {
        const stream = new FakeStream(context.requestHeader);
        streams.push(stream);
        opened.push(stream);
        context.signal.addEventListener("abort", () =>
          stream.outbox.push({ kind: "end" })
        );
        (async () => {
          try {
            for await (const message of requests) {
              stream.receive(message);
            }
          } catch {
            // The worker's side broke off; the stream ends below.
          }
          stream.workerEnded();
        })();
        while (true) {
          // biome-ignore lint/performance/noAwaitInLoops: the fake sends its messages in order
          const out = await stream.outbox.take(60_000, "server message");
          if (out.kind === "end") {
            if (out.error) {
              throw out.error;
            }
            return;
          }
          yield out.message;
        }
      },
    });
  };
  return {
    transport: createRouterTransport(routes),
    routes,
    streams,
    nextStream: (timeoutMs = 2000) => opened.take(timeoutMs, "stream"),
  };
};
