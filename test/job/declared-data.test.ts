/**
 * The data of a declared error of a job on the wire: its JSON side by the schema of the error, so that a caller with
 * the definition reads back what the job threw. The same for `serve()` and for a worker.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { create } from "@bufbuild/protobuf";
import { z } from "zod";
import { defineError, defineJob } from "../../src/index";
import { serve } from "../../src/serve";
import type { WorkerHandle } from "../../src/worker";
import { createWorker } from "../../src/worker";
import type { TaskAssignment } from "../../src/worker/_generated/worker/v1/worker_pb";
import { TaskAssignmentSchema } from "../../src/worker/_generated/worker/v1/worker_pb";
import { SECRET, signedRequest } from "../serve/harness";
import { goldenServer, makeFakeGateway, server } from "../worker/fake-gateway";

const asText = z.codec(z.string(), z.number(), {
  decode: Number,
  encode: String,
});

const Declined = defineError("card_declined", {
  data: z.object({ after: asText }),
  retry: false,
});

const jobThat = (fails: () => never) =>
  defineJob(
    { slug: "charge", input: z.unknown(), errors: [Declined] },
    (): null => fails()
  );

const charge = jobThat(() => {
  throw new Declined({ after: 5 }, "no funds");
});
/** Plain JavaScript may give data that the schema refuses. */
const broken = jobThat(() => {
  throw new Declined({ after: "soon" } as never, "no funds");
});

const workers: WorkerHandle[] = [];
afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
});

const served = async (job: typeof charge) => {
  const response = await serve({
    jobs: [job],
    signingSecret: SECRET,
    logger: false,
  })(await signedRequest({ job: "charge" }));
  return { status: response.status, body: await response.json() };
};

const worked = async (job: typeof charge) => {
  const gateway = makeFakeGateway();
  const worker = createWorker({
    apiKey: "sk_test_worker",
    apiUrl: "http://127.0.0.1:1",
    jobs: [job],
    logger: false,
    transport: gateway.transport,
  });
  workers.push(worker);
  const starting = worker.start();
  const stream = await gateway.nextStream();
  await stream.next("registration");
  stream.connect();
  await starting;
  const golden = goldenServer("task_assignment_job").payload
    .value as TaskAssignment;
  stream.send(
    server({
      payload: {
        case: "taskAssignment",
        value: create(TaskAssignmentSchema, {
          ...golden,
          hmacSignature: "",
          hmacTimestamp: "",
          jobSlug: "charge",
        }),
      },
    })
  );
  return await stream.next("taskResult");
};

describe("the data of a declared error of a job", () => {
  test("serve() sends what the schema encodes", async () => {
    expect(await served(charge)).toMatchObject({
      status: 422,
      body: {
        type: "card_declined",
        message: "no funds",
        retry: false,
        data: { after: "5" },
      },
    });
  });

  test("a worker sends what the schema encodes", async () => {
    const { declaredError } = await worked(charge);
    expect(declaredError).toMatchObject({
      type: "card_declined",
      message: "no funds",
      retry: false,
    });
    expect(
      JSON.parse(new TextDecoder().decode(declaredError?.dataJson))
    ).toEqual({ after: "5" });
  });

  test("data that does not fit makes the error undeclared, and its message says why", async () => {
    const { body } = await served(broken);
    expect(JSON.stringify(body)).not.toContain('"type":"card_declined"');
    const { declaredError, errorMessage } = await worked(broken);
    expect(declaredError).toBeUndefined();
    expect(errorMessage).toContain("does not fit its schema");
  });
});
