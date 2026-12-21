# Conformance app

A small app on `@strait/ts` that the conformance suite of the Strait server (`internal/e2e` in `strait-dev/strait`:
SDK-153, SDK-151, WFL-234) starts and drives against a real v2 server. It runs from the packed tarball of the SDK, as
customers install it, not from `src/`. This page is all the suite needs: it says how to install and start the app,
and what each job and workflow takes, does and returns.

It runs on Bun 1.2 or newer (the repo uses 1.4).

## Install

From a checkout of `strait-dev/strait-ts`, build the SDK, pack it with `bun pm pack` and install the tarball into the
app:

```sh
sh test/conformance-app/pack.sh
```

To test a tarball made elsewhere (the release candidate), name it:

```sh
STRAIT_TS_TARBALL=/path/to/strait-ts-0.7.0.tgz sh test/conformance-app/pack.sh
```

Either way the tarball ends up as `test/conformance-app/strait-ts.tgz`, and `bun install` puts it, `effect` and the
worker's peers (`@bufbuild/protobuf`, `@connectrpc/connect`, `@connectrpc/connect-node`) in
`test/conformance-app/node_modules`. The app resolves `@strait/ts` from there.

## Start and register

Run these in `test/conformance-app`:

```sh
bun run start      # bun main.ts start
bun run register   # bun main.ts register
```

`start` runs until it gets `SIGTERM`. It prints one JSON line per event to stdout; the line
`{"message":"conformance app ready",...}` says it is up. `GET /healthz` answers
`200 {"ok":true,"mode":"serve","codeVersion":"v1"}` once it is ready. In worker mode the HTTP server starts only after
the gateway answered `connected`, so `/healthz` is the readiness check in both modes.

`register` (serve mode) registers the five jobs with `syncJobs` at `STRAIT_CONFORMANCE_URL?strait_job=<slug>` and the
four workflows with `POST /v2/workflows/register`, at `STRAIT_CONFORMANCE_URL`, with the code version
`STRAIT_CODE_VERSION` and the signing secret `STRAIT_SIGNING_SECRET`. Run it once per code version: `v1` and `v2` have
the same slugs and other definitions. It prints the result as JSON. In worker mode it registers nothing and exits 0:
the worker sends its jobs, workflows and code version when it connects.

| Exit code | Meaning                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------- |
| 0         | Stopped by `SIGTERM`, or `register` done                                                                      |
| 1         | A variable is missing or wrong (the JSON line names it), the worker stopped on an error, or `register` failed |
| 86        | The crash switch fired (below)                                                                                |

## Environment

| Variable                         | Default                             | What it is                                                                                                                                                                                                              |
| -------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STRAIT_CONFORMANCE_MODE`        | `serve`                             | `serve`: jobs and workflows behind `serve()` on `POST /api/strait`. `worker`: the same jobs and workflows on `createWorker()`.                                                                                          |
| `STRAIT_CODE_VERSION`            | `v1`                                | `v1` or `v2`: the code version the app runs and reports (see "Two code versions").                                                                                                                                      |
| `PORT`                           | `3000`                              | The HTTP port: `/api/strait` (serve mode) and `/healthz` (both modes).                                                                                                                                                  |
| `STRAIT_SIGNING_SECRET`          | none                                | The endpoint signing secret. Required in serve mode; in worker mode, unset accepts unsigned assignments. `register` sends it as the secret of the jobs and of the workflow endpoint, which needs 32 to 4096 characters. |
| `STRAIT_API_URL`                 | `https://api.strait.dev`            | The REST API: the run context, workflow saves and large values in both modes, and `register`.                                                                                                                           |
| `STRAIT_API_KEY`                 | none                                | A project API key: required by `register` and by worker mode.                                                                                                                                                           |
| `STRAIT_WORKER_ADDR`             | none                                | The worker gateway, `host:port` or a URL. Required in worker mode. Plain `http` is allowed for local hosts only.                                                                                                        |
| `STRAIT_CONFORMANCE_URL`         | `http://localhost:$PORT/api/strait` | The URL Strait calls the app at, which `register` sends. Set it when the server reaches the app at another host.                                                                                                        |
| `STRAIT_CONFORMANCE_CRASH_AFTER` | none                                | The name of a run step: the process exits with code 86 right after that step is saved.                                                                                                                                  |

## Jobs

The same five jobs run over `serve()` (each at `POST /api/strait?strait_job=<slug>`) and over the worker. A call over
`serve()` must carry `X-Run-Token` for its run context calls, or they fail with `strait.missing_run_token`.

| Slug                  | Input                                | Output                                                                      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------- | ------------------------------------ | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conformance-echo`    | `{"message": string}`                | `{"echo": message}`                                                         |                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `conformance-decline` | `{"reason": string}`                 | none                                                                        | Always throws the declared error below.                                                                                                                                                                                                                                                                                                                                                                                 |
| `conformance-context` | `{"key": string, "value": any JSON}` | `{"attempt": n, "previousCheckpoint": checkpoint or null, "stored": value}` | Uses the run context, in this order: `ctx.heartbeat()` (`POST /v2/sdk/runs/{run_id}/heartbeat`), `ctx.checkpoint({"attempt": n, "key": key})` (`POST .../checkpoints`), `ctx.data.set(key, value)` (`POST .../state`), `ctx.data.get(key)` (`GET .../state/{key}`). `previousCheckpoint` is the checkpoint Strait sent with the attempt (`X-Last-Checkpoint`), so attempt 2 of a run sees `{"attempt": 1, "key": key}`. |
| `conformance-slow`    | `{"ms": number}`                     | `{"slept": ms}`                                                             | Waits `ms` milliseconds. With a deadline shorter than `ms`, it stops at the deadline and the attempt ends `strait.deadline_exceeded`, which Strait retries.                                                                                                                                                                                                                                                             |
| `conformance-flaky`   | `{}`                                 | `{"attempt": 2}`                                                            | Fails on attempt 1 with a plain error, which Strait retries (over `serve()`: `500` `strait.job_failed`); returns `{"attempt": n}` on attempt n >= 2. It keeps no state, so every run behaves the same.                                                                                                                                                                                                                  |

The declared error of `conformance-decline`:

```json
{
  "type": "conformance_declined",
  "message": "declined: <reason>",
  "retry": false,
  "data": { "reason": "<reason>" }
}
```

Over `serve()` it is the answer `422` with `Content-Type: application/vnd.strait.error+json`; on the worker it is the
declared error of the result. Strait must not retry it. `strait.deadline_exceeded` over `serve()` is `503` with
`"retry": true`. An input that does not fit its schema is `strait.invalid_input`, not retried.

## Workflows

| Slug                       | API                          | What it is                                                                      |
| -------------------------- | ---------------------------- | ------------------------------------------------------------------------------- |
| `conformance-flow`         | Promise (`@strait/ts`)       | The flow below.                                                                 |
| `conformance-flow-effect`  | Effect (`@strait/ts/effect`) | The same flow; it invokes `conformance-child-effect` as its child.              |
| `conformance-child`        | Promise                      | Input `{"orderId": string}`, one run step `greet`, output `{"child": orderId}`. |
| `conformance-child-effect` | Effect                       | The same as `conformance-child`.                                                |

The input of both flows:

```json
{ "orderId": "ord_1", "sleep": "2s", "eventTimeout": "10s" }
```

`sleep` and `eventTimeout` are optional durations (milliseconds as a number, or `"500ms"`, `"30s"`, `"5m"`, `"1h"`,
`"1d"`), with the defaults shown. Keep them short in tests.

### Steps

Both flavors save the same journal. In order, with the type and name of each row:

| #   | Row                                               | What Strait does                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `defer` `release`                                 | Registers a cleanup. After the run ends, Strait runs the cleanup call: one row `cleanup` `release`, completed.                                                                                                                                                                                                                                                                                         |
| 2   | `run` `charge`                                    | Saved with `{"charged": orderId}`.                                                                                                                                                                                                                                                                                                                                                                     |
| 3   | `sleep` `cool-off`                                | The run waits `sleep`.                                                                                                                                                                                                                                                                                                                                                                                 |
| 4   | `wait_for_event` `shipped`                        | The run waits for the event `conformance.shipped:<orderId>`, at most `eventTimeout`. Its payload is the value; after the timeout the value is `null` and the row says `timed_out`.                                                                                                                                                                                                                     |
| 5   | `invoke` `child`                                  | Starts a child run of `conformance-child` (Promise flow) or `conformance-child-effect` (Effect flow) with `{"orderId": orderId}`, and waits for its output `{"child": orderId}`.                                                                                                                                                                                                                       |
| 6   | `invoke` `job`                                    | Starts a child run of the job `conformance-echo` with `{"message": orderId}`, and waits for its output `{"echo": orderId}`.                                                                                                                                                                                                                                                                            |
| 7   | `step.all` `checks`                               | Two branches at once: branch `ok` saves `run` `ok` with `{"ok": true}` (branch path `checks:0:ok`), branch `declined` saves `run` `decline` failed with the declared error `conformance_declined`, data `{"reason": "conformance"}`, `retry: false` (branch path `checks:0:declined`), and is not tried again. The flow catches the error; the run goes on. The SDK saves no row for the group itself. |
| 8   | v1: `run` `ship`                                  | Saved with `{"path": "v1"}`.                                                                                                                                                                                                                                                                                                                                                                           |
| 8   | v2: `patched` `v2-shipping`, then `run` `ship-v2` | A run that reaches this point on v2 saves the marker and `ship-v2` with `{"path": "v2"}`. A run whose journal already has rows past this point (it saved `ship` on v1) takes the old way: no marker, and `ship` replays.                                                                                                                                                                               |

The output of a completed run:

```json
{
  "flavor": "promise",
  "orderId": "ord_1",
  "charge": { "charged": "ord_1" },
  "shipped": { "carrier": "conformance" },
  "child": { "child": "ord_1" },
  "job": { "echo": "ord_1" },
  "checks": {
    "caught": "conformance_declined",
    "data": { "reason": "conformance" }
  },
  "ship": "v1",
  "codeVersion": "v1"
}
```

`flavor` is `effect` for `conformance-flow-effect`. `shipped` is the event payload, or `null` after the timeout.
`ship` is `v1` or `v2` by the way the run took at step 8. `codeVersion` is the `STRAIT_CODE_VERSION` of the process
that ran the last call.

### Two code versions

`STRAIT_CODE_VERSION=v1` and `v2` serve the same slugs. The only change is step 8, behind `step.patched("v2-shipping")`:

- A run started on v2 ends with `"ship": "v2"`.
- A run started on v1 that is still before step 8 (say, waiting for the event), moved to v2, ends with `"ship": "v2"`
  and `"codeVersion": "v2"`.
- A run that completed on v1, retraced on v2 against its journal, replays every step and ends with `"ship": "v1"` and
  `"codeVersion": "v2"`, without `code_changed`.

### Crash after step N

With `STRAIT_CONFORMANCE_CRASH_AFTER=<name>`, the process exits with code 86 right after Strait answered the save of
the run step `<name>` of `conformance-flow` or `conformance-flow-effect`, before the call answers: `charge`, `ship` or
`ship-v2`. Only a step this process ran fires the switch: a step the journal gave back does not. So after a crash at
`charge`, start the app again (with or without the variable); the next call of the run replays `charge`, does not run it
again and goes on to `cool-off`. A new run started while the variable is set crashes at the same step.

In serve mode Strait sees the connection drop; on the worker it sees the stream end.

## Self-test

`app.test.ts` proves the app with no server: every workflow on `@strait/ts/testing` (both flavors, both code versions,
the retrace from v1 to v2, the event timeout and the crash switch), and every job through the app's own `serve()`
handler with calls signed on WebCrypto, against a small fake of the run API.

```sh
cd test/conformance-app && bun run test   # against the installed tarball
bun test test/conformance-app             # from the repo root, against src/ when nothing is installed
```

`process.test.ts` (repo only) starts `main.ts` as a real process with `STRAIT_CONFORMANCE_CRASH_AFTER=charge`, sends it
a signed workflow call, checks that it exits with code 86 after `charge` is saved, and that a new process goes on from
the journal.
