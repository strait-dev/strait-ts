/**
 * A worker in a process of its own, for the tests of what a worker prints: `no-gateway` points it at a port nothing
 * listens on, `job-throws` runs a job that throws. It prints `scenario done` itself, and nothing else.
 */

import { create } from "@bufbuild/protobuf";
import { sleep } from "bun";
import { createWorker } from "../../src/worker";
import type { TaskAssignment } from "../../src/worker/_generated/worker/v1/worker_pb";
import { TaskAssignmentSchema } from "../../src/worker/_generated/worker/v1/worker_pb";
import { goldenServer, makeFakeGateway, server } from "../worker/fake-gateway";

const noGateway = async () => {
  const worker = createWorker({
    address: "127.0.0.1:1",
    reconnect: { initialDelayMs: 20, maxDelayMs: 20, jitter: 0 },
  });
  worker.start().catch(() => undefined);
  await sleep(400);
  await worker.stop();
};

const jobThrows = async () => {
  const gateway = makeFakeGateway();
  const worker = createWorker({
    transport: gateway.transport,
    jobs: [
      {
        slug: "send-receipt",
        run: () => {
          throw new Error("the printer is on fire");
        },
      },
    ],
  });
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
        }),
      },
    })
  );
  const result = await stream.next("taskResult");
  if (result.errorMessage !== "the printer is on fire") {
    throw new Error(`the job did not run: ${result.errorMessage}`);
  }
  await worker.stop();
};

await (process.argv[2] === "job-throws" ? jobThrows() : noGateway());
console.log("scenario done");
process.exit(0);
