# Strait TypeScript SDK

The words of `@strait/ts`, the SDK customers use to run their code on Strait. They follow the server's glossary
(`strait-dev/strait`, `GLOSSARY.md`); a word here means the same there.

## Work

**Job**:
A named piece of customer code that Strait calls, through an HTTP endpoint or a worker.
_Avoid_: Task, function

**Workflow**:
A customer's durable function, written as `step.*` calls, whose steps Strait saves so it survives crashes and waits.
_Avoid_: Flow, DAG, pipeline

**Pipeline**:
A fixed graph of steps, defined as config, that Strait runs.
_Avoid_: Workflow, DAG

**Step**:
One named piece of work in a workflow, or one node of a pipeline.
_Avoid_: Task, activity

**Run**:
One execution of a job, a pipeline or a workflow, from start to finish.
_Avoid_: Execution, job run, workflow run

**Attempt**:
One try at a run. A retry is a new attempt of the same run.
_Avoid_: Try, execution

**Replay**:
A new run, linked to one that ended, with the same input.
_Avoid_: Retry, rerun, retrace

## Where code runs

**HTTP endpoint**:
A customer URL that Strait calls to run a job or a workflow; with this SDK, the handler `serve()` makes.
_Avoid_: Webhook, function, route handler

**Host**:
The platform or framework an HTTP endpoint runs on, such as Vercel, Cloudflare Workers, AWS Lambda or Express.
_Avoid_: Provider, platform adapter

**Worker**:
A long-running customer process that holds a connection to Strait and runs jobs and workflows.
_Avoid_: Runner, agent, Cloudflare Worker (that is a host)

**Gateway**:
Strait's side of a worker's connection.
_Avoid_: Server (alone), broker

**Endpoint signing secret**:
The secret Strait signs each call to an HTTP endpoint with, and the SDK checks.
_Avoid_: Webhook secret, API key

**Code version**:
One build of a customer's code, as registered with Strait. A run stays on the code version it started on.
_Avoid_: Release, deployment, workflow version

**Registration**:
Telling Strait which jobs, workflows and tools a code version serves, and where.
_Avoid_: Sync, deploy (that is the CLI command)

## Inside a workflow

**Call**:
One visit of Strait to a workflow's code: it retraces the saved steps, runs new ones, and ends with one call outcome.
_Avoid_: Invocation, attempt, tick

**Call outcome**:
How a call ended: completed, failed, waiting, continue, step failed, or code changed.
_Avoid_: Status, result

**Retrace**:
A call going through saved steps and taking their results without running them.
_Avoid_: Replay, re-execution

**Step journal**:
The saved steps of one workflow run.
_Avoid_: History, event log

**Step save**:
The moment Strait accepts a step's result into the step journal; after it the step never runs again in that run.
_Avoid_: Checkpoint, commit

**Step key**:
The identity of a step in its run: its branch path, its name, and a counter for a repeated name.
_Avoid_: Step id, index

**Branch path**:
Where a step sits inside the parallel parts (`all`, `race`, `select`) of a workflow.
_Avoid_: Thread, fiber

**Wait**:
Something a workflow run needs before it can go on: a time, an event or a child run.
_Avoid_: Signal, block

**Event**:
A key and a payload that customer code sends to Strait, and that a run may wait for.
_Avoid_: Signal, message, webhook

**Time budget**:
How long one call may start new steps before it hands the run back.
_Avoid_: Timeout

**Patch marker**:
A named point in workflow code that lets new runs take new code while old runs keep their old path.
_Avoid_: Migration, version check

**Cleanup step**:
A step registered with `step.defer` that runs when the run ends, whatever the outcome.
_Avoid_: Finalizer, undo

**Declared error**:
A failure that customer code gave a type and a retry choice; the docs call it a typed error.
_Avoid_: Expected error, business error

**Large value**:
A payload or result kept in object storage, with a reference in its place.
_Avoid_: Blob, attachment

## Inside a job

**Run token**:
The token a run's code uses to call the run API; it lives as long as the attempt.
_Avoid_: API key, session

**Run data**:
Keys and values that a run's code saves while it runs.
_Avoid_: Run state, memory

**Job memory**:
Keys and values a job keeps across its runs.
_Avoid_: Run data, cache

**Checkpoint**:
A job's own saved progress, so a later attempt can resume from it.
_Avoid_: Step save, snapshot

**Typed tool**:
A tool defined in code with a schema for its input, served by a worker.
_Avoid_: Function tool, SDK tool

## Using the SDK

**Definition**:
The value that `defineJob`, `defineWorkflow` or `defineEvent` gives: a name, its schemas and its types.
_Avoid_: Job object, registration, reference

**App**:
The jobs, workflows and events of one service in one value, from `defineApp`.
_Avoid_: Registry, router, manifest

**Coding agent**:
An AI assistant that writes a customer's code with this SDK; the main reader of its types and docs.
_Avoid_: Agent (alone: in Strait an agent is something Strait runs), copilot, bot

**Promise API**:
The SDK as plain async functions, from `@strait/ts`, with no Effect types.
_Avoid_: Async flavor, default API

**Effect API**:
The same SDK as Effect values, from `@strait/ts/effect`.
_Avoid_: Effect flavor, advanced API

**Test engine**:
An in-memory Strait in `@strait/ts/testing` that runs a workflow or a job by the same rules as the server.
_Avoid_: Mock, test client, simulator
