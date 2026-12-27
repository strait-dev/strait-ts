import { afterEach, describe, expect, test } from "bun:test";
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { Result } from "effect";
import type { WorkerOptions } from "../../src/worker";
import { createWorker, WorkerError } from "../../src/worker";
import { ErrorDetailSchema } from "../../src/worker/_generated/worker/v1/worker_pb";
import { parseWorkerAddress, toGatewayClosed } from "../../src/worker/connect";
import { defineWorkflow } from "../../src/workflow/index";
import { rejection } from "../client/flavors";
import { makeFakeGateway } from "./fake-gateway";

describe("parseWorkerAddress", () => {
  const urls: readonly (readonly [string, string])[] = [
    ["grpc.strait.dev:443", "https://grpc.strait.dev"],
    ["  grpc.strait.dev:8443 ", "https://grpc.strait.dev:8443"],
    ["https://grpc.strait.dev/ignored?x=1", "https://grpc.strait.dev"],
    // A bare local address is a dev server, which has no certificate.
    ["localhost:50051", "http://localhost:50051"],
    ["127.0.0.1:50051", "http://127.0.0.1:50051"],
    ["[::1]:50051", "http://[::1]:50051"],
    ["http://localhost:50051", "http://localhost:50051"],
    ["https://localhost:50051", "https://localhost:50051"],
    ["HTTPS://localhost:50051", "https://localhost:50051"],
  ];
  for (const [address, url] of urls) {
    test(`${address.trim()} is ${url}`, () => {
      expect(parseWorkerAddress(address)).toEqual(Result.succeed(url));
    });
  }

  test("plain HTTP to another host is refused, so the key is never sent in the clear", () => {
    for (const address of [
      "http://grpc.strait.dev",
      "http://localhost.evil.example:50051",
      "ftp://localhost",
    ]) {
      const parsed = parseWorkerAddress(address);
      if (Result.isSuccess(parsed)) {
        throw new Error(`${address} was accepted as ${parsed.success}`);
      }
      expect(parsed.failure.message).toContain("Use an https:// address");
    }
  });

  test("allowHttp takes plain HTTP to any host, and no other protocol; a bare host stays https", () => {
    expect(parseWorkerAddress("http://strait:50051/x", true)).toEqual(
      Result.succeed("http://strait:50051")
    );
    expect(parseWorkerAddress("strait:50051", true)).toEqual(
      Result.succeed("https://strait:50051")
    );
    expect(Result.isFailure(parseWorkerAddress("ftp://strait", true))).toBe(
      true
    );
  });

  test("something that is no host says which setting to change", () => {
    const parsed = parseWorkerAddress("not a host");
    expect(Result.isFailure(parsed) && parsed.failure.message).toContain(
      "STRAIT_WORKER_ADDR"
    );
  });
});

describe("toGatewayClosed", () => {
  test("carries the detail of the gateway", () => {
    const error = new ConnectError("raw", Code.ResourceExhausted, undefined, [
      {
        desc: ErrorDetailSchema,
        value: create(ErrorDetailSchema, {
          message: "too many workers",
          code: 7,
          field: "worker_id",
          retryAfterMs: 1500n,
          minimumVersion: "1.0",
          maximumVersion: "1.2",
        }),
      },
    ]);
    expect(toGatewayClosed(error)).toMatchObject({
      status: "resource_exhausted",
      message: "too many workers",
      code: 7,
      field: "worker_id",
      retryAfterMs: 1500,
      minimumVersion: "1.0",
      maximumVersion: "1.2",
    });
  });

  test("an error with no detail keeps the message of the transport", () => {
    expect(
      toGatewayClosed(new ConnectError("no route", Code.Unavailable))
    ).toMatchObject({
      status: "unavailable",
      message: "no route",
      code: 0,
      retryAfterMs: 0,
    });
    expect(toGatewayClosed(new Error("socket hang up"))).toMatchObject({
      status: "unknown",
      message: "socket hang up",
    });
  });
});

describe("createWorker: a setting it cannot use stops the start", () => {
  const NAMES = [
    "STRAIT_ALLOW_HTTP",
    "STRAIT_API_KEY",
    "STRAIT_API_URL",
    "STRAIT_BASE_URL",
    "STRAIT_WORKER_ADDR",
    "STRAIT_CODE_VERSION",
  ] as const;
  const before = Object.fromEntries(
    NAMES.map((name) => [name, process.env[name]])
  );
  afterEach(() => {
    for (const name of NAMES) {
      const value = before[name];
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });

  const refused = async (options: WorkerOptions): Promise<string> => {
    const worker = createWorker(options);
    const error = await rejection(worker.start());
    expect(error).toBeInstanceOf(WorkerError);
    // The same error ends `closed`, for a program that only awaits that.
    expect(await rejection(worker.closed)).toBe(error);
    return (error as WorkerError).message;
  };
  const usable: WorkerOptions = {
    apiKey: "sk_test_worker",
    apiUrl: "https://api.example.com",
    transport: makeFakeGateway().transport,
  };

  test("no key, and a key that is blank", async () => {
    delete process.env.STRAIT_API_KEY;
    expect(await refused({ ...usable, apiKey: undefined })).toContain(
      "Set STRAIT_API_KEY"
    );
    process.env.STRAIT_API_KEY = "  ";
    expect(await refused({ ...usable, apiKey: undefined })).toContain(
      "Set STRAIT_API_KEY"
    );
  });

  test("no URL of the REST API, and one that is blank", async () => {
    delete process.env.STRAIT_BASE_URL;
    for (const value of [undefined, "  "]) {
      if (value === undefined) {
        delete process.env.STRAIT_API_URL;
      } else {
        process.env.STRAIT_API_URL = value;
      }
      // biome-ignore lint/performance/noAwaitInLoops: one environment after the other
      expect(await refused({ ...usable, apiUrl: undefined })).toContain(
        "set STRAIT_API_URL"
      );
    }
  });

  test("no address, and an address that is not safe", async () => {
    delete process.env.STRAIT_WORKER_ADDR;
    expect(await refused({ apiKey: "sk" })).toContain("Set STRAIT_WORKER_ADDR");
    process.env.STRAIT_WORKER_ADDR = "http://grpc.example.com";
    expect(await refused({ apiKey: "sk" })).toContain("STRAIT_ALLOW_HTTP=true");
  });

  test("allowHttp and STRAIT_ALLOW_HTTP take a REST API over plain http in a private network", async () => {
    const started = async (options: WorkerOptions) => {
      const worker = createWorker({
        ...options,
        transport: makeFakeGateway().transport,
        apiUrl: "http://strait:8080",
        logger: false,
      });
      const start = rejection(worker.start());
      await worker.stop();
      return ((await start) as WorkerError).code;
    };
    // The settings are taken: only the stop ends the start.
    expect(await started({ apiKey: "sk", allowHttp: true })).toBe(
      "worker_stopped"
    );
    process.env.STRAIT_ALLOW_HTTP = "true";
    expect(await started({ apiKey: "sk" })).toBe("worker_stopped");
    expect(
      await refused({
        ...usable,
        apiUrl: "http://strait:8080",
        allowHttp: false,
      })
    ).toContain("STRAIT_ALLOW_HTTP=true");
  });

  test("slots, slugs, workflow names, ids and code versions", async () => {
    for (const slots of [0, 1.5, 1025]) {
      // biome-ignore lint/performance/noAwaitInLoops: one refusal after the other
      expect(await refused({ ...usable, slots })).toContain(
        `slots is ${slots}`
      );
    }
    const job = { slug: "resize", run: () => null };
    expect(await refused({ ...usable, jobs: [job, job] })).toContain(
      'Two jobs have the slug "resize"'
    );
    const flow = defineWorkflow({ slug: "flow" }, () => 1);
    expect(await refused({ ...usable, workflows: [flow, flow] })).toContain(
      'Two workflows have the slug "flow"'
    );
    // 43 characters of three bytes: over the limit in bytes only.
    expect(
      await refused({ ...usable, workerId: "\u20ac".repeat(43) })
    ).toContain("longer than 128 bytes");
    expect(await refused({ ...usable, codeVersion: "v 1" })).toContain(
      'The code version "v 1"'
    );
  });

  test("drain and stop before start resolve", async () => {
    const worker = createWorker(usable);
    await worker.drain();
    await worker.stop();
  });
});
