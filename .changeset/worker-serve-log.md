---
"@strait/ts": minor
---

The worker and `serve()` say what goes wrong.

- Each failed attempt of a job, a workflow call, a step or a tool is logged with its run id, slug, attempt, code,
  message and stack. Known secrets, inputs, outputs and headers are cut out of every line. `logger` on `createWorker`
  and `serve` takes a level, a function or `false`; the default is the console, as text on a terminal and as JSON
  lines elsewhere.
- A worker says when it is connected, why it cannot connect and when it tries again. `reconnects_exhausted` names the
  address and the last reason. A gateway that does not answer a registration for 30 s is a failed try.
- A worker with no signing secret warns once that it runs unsigned calls. An empty `signingSecret` is refused.
- `start()` rejects with `worker_stopped` when `stop()` or `drain()` came before the worker was connected; it resolved
  before. `drain()` without a connection ends.
- `apiUrl`, `address`, `apiKey` and the times of a worker are checked at `start()`, with the name of the option and of
  the environment variable. A plain `http` API URL is refused, but for localhost.
- The output of a job is the same JSON on a worker as in `serve()`: a `Date`, an `undefined` field and `toJSON` work.
  A BigInt, NaN, Infinity, a cycle, a Map, a Set, a Promise and bytes are refused in both, with the place of the value.
  `serve()` sent NaN as `null` and a Map as `{}` before.
- A thrown value that is no `Error` reaches Strait as readable text and not as `[object Object]`.
- The Fastify plugin reads calls up to 4 MiB.
