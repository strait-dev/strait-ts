// Calls a job of the server that `npm run dev` started, the way Strait does: `npm run call`.
// Another job: `npm run call -- <slug> <input as JSON>`.
import { createHmac } from "node:crypto";

const [slug = "summarize", input = '{"text":"Hello from Strait"}'] =
  process.argv.slice(2);
const url = `http://localhost:${process.env.PORT ?? "3000"}/api/strait?strait_job=${slug}`;

const runId = `run_local_${Date.now()}`;
const timestamp = String(Math.floor(Date.now() / 1000));
// Without a secret, the server in development does not look at the signature.
const signature = createHmac("sha256", process.env.STRAIT_SIGNING_SECRET ?? "")
  .update(`${timestamp}.${runId}.${input}`)
  .digest("hex");

try {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "strait-idempotency-key": runId,
      "x-attempt": "1",
      "x-run-id": runId,
      "x-strait-signature": `v1=${signature}`,
      "x-strait-timestamp": timestamp,
    },
    body: input,
  });
  console.log(response.status, await response.text());
  process.exitCode = response.ok ? 0 : 1;
} catch {
  console.error(`No answer from ${url}. Start the server first: npm run dev`);
  process.exitCode = 1;
}
