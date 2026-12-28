/**
 * The faults `bun run mutants` plants, one at a time, to see that a test goes red. Each is a mistake a person could
 * make in that line, and one that a user would feel: a step that runs twice, an answer that is lost, a signature that
 * passes. A fault with `survives` is one no test catches, with the reason.
 */

export interface Fault {
  readonly file: string;
  /** The code to change. It must be in the file exactly once. */
  readonly find: string;
  readonly replace: string;
  readonly survives?: string;
  /** What breaks, in a few words. */
  readonly what: string;
}

export interface Area {
  readonly faults: readonly Fault[];
  readonly name: string;
  /** The tests that must notice. */
  readonly tests: readonly string[];
}

const STATE = "src/workflow/core/state.ts";
const SAVER = "src/workflow/core/saver.ts";
const BRANCH = "src/workflow/core/branch.ts";
const GROUPS = "src/workflow/core/groups.ts";
const CORE_CALL = "src/workflow/core/call.ts";
const WORKER = "src/worker/worker.ts";
const WORKER_CALL = "src/worker/call.ts";
const SIGNATURE = "src/worker/signature.ts";
const VERIFY = "src/verify/index.ts";
const SIGNED_CALL = "src/worker/signed-call.ts";
const JOB_CALL = "src/serve/job-call.ts";
const SECRETS = "src/log/secrets.ts";
const FAILURES = "src/log/failures.ts";
const CONNECTION_LOG = "src/worker/connection-log.ts";
const HTTP = "src/client/http.ts";
const SSE = "src/client/sse.ts";
const PARSER = "src/client/sse-parser.ts";
const SUBSCRIBE = "src/composition/subscribe.ts";

export const AREAS: readonly Area[] = [
  {
    name: "workflow core",
    tests: ["test/workflow", "test/testing"],
    faults: [
      {
        file: SAVER,
        what: "a race goes on with its own winner, not with the saved one",
        find: "saved.decided_by ?? (saved.fresh === true ? step.decided_by : undefined)",
        replace: "step.decided_by ?? saved.decided_by",
      },
      {
        file: SAVER,
        what: "a save has more steps than Strait takes",
        find: "        batch.length < Limits.saveRequestSteps &&\n",
        replace: "",
      },
      {
        file: STATE,
        what: "a stopped branch that waits for its next try blocks the run",
        find: "if (state.sleepers.delete(sleeper)) {\n              state.unblock(key);",
        replace: "if (state.sleepers.delete(sleeper)) {",
      },
      {
        file: "src/testing/engine.ts",
        what: "the waits of a cleanup do not count for the timeout of its run",
        find: "waited += delay;",
        replace: "",
      },
      {
        file: "src/testing/rules.ts",
        what: "the test engine does not try a cleanup again",
        find: ' || step.type === "cleanup"',
        replace: "",
      },
      {
        file: STATE,
        what: "a late row that is not final replaces a final one",
        find: "if (old !== undefined && isFinal(old) && !isFinal(row)) {",
        replace: "if (old !== undefined && isFinal(old) && isFinal(row)) {",
      },
      {
        file: STATE,
        what: "a step of another type in the journal is taken as the same step",
        find: "if (row.type !== type) {",
        replace: 'if (row.type !== type && type === "") {',
      },
      {
        file: STATE,
        what: "code that no longer meets every row of the journal goes on",
        find: "if (this.met.size !== this.journalSize) {",
        replace: "if (this.met.size > this.journalSize) {",
      },
      {
        file: STATE,
        what: "new steps start after the budget of the call",
        find: "if (state.pause || now >= state.budgetEnd) {",
        replace: "if (state.pause) {",
      },
      {
        file: STATE,
        what: "new steps start after a pause",
        find: "if (state.pause || now >= state.budgetEnd) {",
        replace: "if (now >= state.budgetEnd) {",
      },
      {
        file: STATE,
        what: "a failed step is tried again with no wait",
        find: "if (delay <= 0) {",
        replace: "if (delay <= 1e12) {",
      },
      {
        file: STATE,
        what: "only the first page of the journal is read",
        find: "after = page.next;",
        replace: "after = undefined;",
      },
      {
        file: STATE,
        what: "the idempotency key of a step is the same in every run",
        find: "this.call.idempotency_key",
        replace: '"run"',
      },
      {
        file: BRANCH,
        what: "a finished step runs again on replay",
        find: "    if (row !== undefined && isFinal(row)) {\n      return row;\n    }\n    yield* newWork(branch, { id, type });",
        replace: "    yield* newWork(branch, { id, type });",
      },
      {
        file: STATE,
        what: "a step that ended and that nobody awaited is not seen",
        find: ': state === "running" || !seen;',
        replace: ': state === "running";',
      },
      {
        file: STATE,
        what: "the losers of a race count as steps nobody awaited",
        find: "if (isLost && !branch.canceled) {",
        replace: "if (isLost) {",
      },
      {
        file: BRANCH,
        what: "only the direct losers of a race are canceled",
        find: "return this.aborted || this.parent?.canceled === true;",
        replace: "return this.aborted;",
      },
      {
        file: BRANCH,
        what: "a step nobody awaited starts after the code returned",
        find: "    if (state.notAwaited.length > 0) {\n      // The code",
        replace: "    if (state.notAwaited.length < 0) {\n      // The code",
      },
      {
        file: BRANCH,
        what: "the number of the try does not go up",
        find: "attempt = triesOf(row) + 1;",
        replace: "attempt = triesOf(row);",
      },
      {
        file: BRANCH,
        what: "an error that must not be retried is sent with a retry policy",
        find: "  fields.error.retry !== false &&\n",
        replace: "",
      },
      {
        file: BRANCH,
        what: "two steps of one branch may run at the same time",
        find: "if (this.busy !== undefined) {",
        replace: "if (this.busy === null) {",
      },
      {
        file: BRANCH,
        what: "a step and a patch may share one step key",
        find: "if (counted && this.patchIds.has(name)) {",
        replace: "if (!counted && this.patchIds.has(name)) {",
      },
      {
        file: GROUPS,
        what: "the losers of a race go on",
        find: "        child.aborted = true;\n        Deferred.doneUnsafe(child.stop, Effect.succeed(aborted));",
        replace: "",
      },
      {
        file: GROUPS,
        what: "a group runs one branch more than its limit",
        find: "return ahead < this.limit;",
        replace: "return ahead <= this.limit;",
      },
      {
        file: GROUPS,
        what: "two branches of a group may have one label",
        find: "if (seen.has(label)) {",
        replace: 'if (seen.has(label) && label === "") {',
        survives:
          "labels are the keys of an object or the indexes of a list, so two are never the same; the check is for a new API",
      },
      {
        file: GROUPS,
        what: "step.all does not stop at the first failure",
        find: '(group.options.failFast && ending._tag === "Error"));',
        replace: '(!group.options.failFast && ending._tag === "Error"));',
      },
      {
        file: SAVER,
        what: "a save Strait could not take is given up",
        find: '    case "service_unavailable":\n      return { _tag: "SendAgain", retryAfterMs };',
        replace: '    case "service_unavailable":\n      return stop;',
      },
      {
        file: SAVER,
        what: "a run another worker took over goes on saving",
        find: '    case "claim_lost":\n',
        replace: "",
        survives:
          "claim_lost always comes with status 409, which stops the call as well",
      },
      {
        file: SAVER,
        what: "the second save goes before the first was accepted",
        find: "      return !this.firstSent;",
        replace: "      return true;",
      },
      {
        file: SAVER,
        what: "the first save does not say how many rows the code met",
        find: "const met = first ? state.met.size : undefined;",
        replace: "const met = undefined;",
      },
      {
        file: SAVER,
        what: "a pause in the answer to a save is not followed",
        find: "if (reply.pause === true) {",
        replace: "if (reply.pause === undefined) {",
      },
      {
        file: SAVER,
        what: "waits that resolved and did not fit the answer are not read",
        find: "let more = reply.more === true;",
        replace: "let more = false;",
      },
      {
        file: SAVER,
        what: "a save is sent again without its pause growing",
        find: "delay = Math.min(delay * 2, Limits.saveRetryMostMs);",
        replace: "",
      },
      {
        file: CORE_CALL,
        what: "cleanups run in the order they were made",
        find: "sort((a, b) => b.order - a.order)",
        replace: "sort((a, b) => a.order - b.order)",
      },
      {
        file: CORE_CALL,
        what: "a cleanup run whose cleanups failed says completed",
        find: "if (ran.failures > 0) {",
        replace: "if (ran.failures > 1e6) {",
      },
      {
        file: CORE_CALL,
        what: "the deadline of the run is not kept",
        find: "      deadline < state.timeoutEnd;",
        replace: "      deadline > state.timeoutEnd;",
      },
    ],
  },
  {
    name: "worker",
    tests: ["test/worker"],
    faults: [
      {
        file: WORKER,
        what: "a slot held after a timeout is not told at once",
        find: "holdsSlot ? tellSlots : Effect.void",
        replace: "Effect.void",
      },
      {
        file: WORKER,
        what: "a new stream does not hear of a held slot",
        find: "held > 0 ? tellSlots : Effect.void",
        replace: "Effect.void",
      },
      {
        file: "src/job/define.ts",
        what: "a slot is free while the handler of a defineJob job still runs",
        find: "running.track(code);",
        replace: "",
      },
      {
        file: WORKER,
        what: "a call sent again runs a second time",
        find: "if (calls.has(received.assignmentId)) {",
        replace: "if (calls.has(received.runId)) {",
      },
      {
        file: WORKER,
        what: "an answer made while the stream was down is not sent",
        find: "if (call.answer !== undefined && call.sentOn === undefined) {",
        replace:
          "if (call.answer === undefined && call.sentOn === undefined) {",
      },
      {
        file: WORKER,
        what: "an answer is forgotten though its stream broke",
        find: "      if (stored) {",
        replace: "      if (stored || call.answer !== undefined) {",
      },
      {
        file: WORKER,
        what: "sent answers are kept while the stream stays open",
        find: "    forgetOldAnswers(now);",
        replace: "",
      },
      {
        file: WORKER,
        what: "saves that wait are not sent on the next stream",
        find: "      yield* session.stream.send(save.message);",
        replace: "      yield* Effect.succeed(save.message);",
      },
      {
        file: WORKER,
        what: "a slot is free while canceled code still runs",
        find: "        if (code.size > 0) {",
        replace: "        if (code.size > 1e6) {",
      },
      {
        file: WORKER,
        what: "a slot is free while code that is out of time still runs",
        find: "        if (code.size > 0) {",
        replace: '        if (code.size > 0 && exit._tag === "Failure") {',
      },
      {
        file: WORKER,
        what: "a workflow call for other code runs anyway",
        find: "scope.call.codeVersion === runningVersion",
        replace: "scope.call.codeVersion !== runningVersion",
      },
      {
        file: WORKER,
        what: "a refused API key is tried again for ever",
        find: '      closed.status === "unauthenticated" ||\n',
        replace: "",
      },
      {
        file: WORKER,
        what: "a drain closes the stream while a call runs",
        find: "Effect.sync(() => running === 0 && !unansweredWork())",
        replace: "Effect.sync(() => running >= 0)",
      },
      {
        file: WORKER,
        what: "the worker does not wait as long as the gateway asks",
        find: "    default:\n      return closed.retryAfterMs > 0",
        replace: "    default:\n      return closed.retryAfterMs > 1e12",
      },
      {
        file: WORKER,
        what: "the heartbeat says held slots are free",
        find: "config.slots - running - held",
        replace: "config.slots - running",
      },
      {
        file: WORKER_CALL,
        what: "a call runs with a signature that was refused",
        find: "  yield* verifyAssignment(\n    assignment,\n    deps.secrets,",
        replace: "  yield* verifyAssignment(\n    assignment,\n    [],",
      },
      {
        file: WORKER_CALL,
        what: "an input that does not match is retried",
        find: "Fix: trigger the run with an input that matches the schema`,\n              false",
        replace:
          "Fix: trigger the run with an input that matches the schema`,\n              true",
      },
      {
        file: WORKER_CALL,
        what: "a handler runs past the timeout of the call",
        find: "  } else if (assignment.timeoutSecs > 0) {\n    candidates.push(assignment.timeoutSecs * 1000);",
        replace:
          "  } else if (assignment.timeoutSecs > 0) {\n    candidates.push(assignment.timeoutSecs * 1e9);",
      },
      {
        file: WORKER_CALL,
        what: "an error declared as final is retried",
        find: "    retry: info.retry ?? true,",
        replace: "    retry: true,",
      },
      {
        file: WORKER_CALL,
        what: "a large output is sent inline",
        find: "if (bytes.length <= Limits.inlineOutputBytes) {",
        replace: "if (bytes.length <= Limits.valueBytes) {",
      },
      {
        file: SIGNATURE,
        what: "the signature of a call with a payload reference is made of nothing",
        find: "ENCODER.encode(yield* refDocument(assignment.payloadRef))",
        replace: "assignment.payloadJson",
      },
      {
        file: SIGNED_CALL,
        what: "an unsigned workflow call that says it is a job runs",
        find: "  assignment.workflowCall !== undefined ||\n",
        replace: "",
      },
      {
        file: SIGNED_CALL,
        what: "a workflow call without its call runs as a job",
        find: "  assignment.runKind === RunKind.WORKFLOW ||\n",
        replace: "",
      },
      {
        file: SIGNED_CALL,
        what: "a signed call beside a job is not checked",
        find: "  assignment.workflowCall !== undefined ||\n  assignment.signedCall !== undefined;",
        replace: "  assignment.workflowCall !== undefined;",
      },
      {
        file: SIGNED_CALL,
        what: "a workflow call runs with a signature that does not match",
        find: "if (!matches) {",
        replace: "if (!matches && body.length === 0) {",
      },
      {
        file: SIGNED_CALL,
        what: "the signature of the secret before is not read",
        find: "signatures: [signature, previousSignature],",
        replace: "signatures: [signature],",
      },
      {
        file: SIGNED_CALL,
        what: "an old workflow call is taken",
        find: "if (!isFreshTimestamp(timestamp, Math.floor(now / 1000))) {",
        replace:
          'if (!isFreshTimestamp(timestamp, Math.floor(now / 1000)) && timestamp === "") {',
      },
      {
        file: SIGNED_CALL,
        what: "a signed job is read as a workflow call",
        find: "        call.runKind === RunKind.WORKFLOW &&\n",
        replace: "",
      },
      {
        file: SIGNED_CALL,
        what: "signed bytes without a workflow call run as a job",
        find: "        call.workflowCall !== undefined &&\n",
        replace: "",
      },
      {
        file: SIGNED_CALL,
        what: "signed bytes of another run are taken",
        find: "call.runId === runId,",
        replace: 'call.runId !== "",',
      },
      {
        file: SIGNED_CALL,
        what: "a workflow call runs twice",
        find: "claims.remember(claim, now);",
        replace: "",
      },
      {
        file: SIGNED_CALL,
        what: "a call that was signed ahead of time runs twice",
        find: "CLAIM_MEMORY_MS + 1000",
        replace: "CLAIM_MEMORY_MS",
      },
      {
        file: SIGNED_CALL,
        what: "what stands beside the signed bytes runs",
        find: "    return call;\n  });",
        replace:
          "    return { ...call, ...assignment, workflowCall: call.workflowCall };\n  });",
      },
      {
        file: WORKER,
        what: "a worker with the secret does not ask for signed calls",
        find: "readsSignedCalls: workerSecrets.length > 0,",
        replace: "readsSignedCalls: false,",
      },
      {
        file: WORKER,
        what: "the signing secret of workers is in the log",
        find: "    ...workerSecrets,\n",
        replace: "",
      },
    ],
  },
  {
    name: "serve and verify",
    tests: ["test/serve", "test/verify.test.ts"],
    faults: [
      {
        file: VERIFY,
        what: "an old call can be sent again",
        find: "return off <= tolerance && off >= -tolerance;",
        replace: "return off <= tolerance;",
      },
      {
        file: VERIFY,
        what: "a call from the future is taken",
        find: "return off <= tolerance && off >= -tolerance;",
        replace: "return off >= -tolerance;",
      },
      {
        file: VERIFY,
        what: "any signature passes",
        find: "if (yield* mac.verify(key, tag, data)) {",
        replace: "if ((yield* mac.verify(key, tag, data)) || true) {",
      },
      {
        file: VERIFY,
        what: "the signature does not cover the run id",
        find: "runId === undefined ?",
        replace: "runId !== null ?",
      },
      {
        file: VERIFY,
        what: "an empty secret signs calls",
        find: 'input.secrets.filter((secret) => secret.trim() !== "")',
        replace: 'input.secrets.filter((secret) => secret !== "none")',
      },
      {
        file: VERIFY,
        what: "the signature of the old secret is not read during a rotation",
        find: "      request.headers.get(SIGNATURE_PREVIOUS_HEADER) ?? undefined,\n",
        replace: "",
      },
      {
        file: VERIFY,
        what: "the second signature of a webhook is not read during a rotation",
        find: "      request.headers.get(SIGNATURE_OLD_HEADER) ?? undefined,\n",
        replace: "",
      },
      {
        file: JOB_CALL,
        what: "a refused job call runs",
        find: "    if (refused !== undefined) {\n      return refused;\n    }\n  }\n  if (runId === undefined) {",
        replace: "  }\n  if (runId === undefined) {",
      },
      {
        file: JOB_CALL,
        what: "a call that names no known job runs the only one",
        find: "    return { job: jobs.find((job) => job.slug === slug), named: slug };",
        replace:
          "    return { job: jobs.find((job) => job.slug === slug) ?? jobs[0], named: slug };",
      },
      {
        file: JOB_CALL,
        what: "a final error is answered as one to retry",
        find: "wire.retry === false ? 422 : 503",
        replace: "wire.retry === true ? 422 : 503",
      },
      {
        file: JOB_CALL,
        what: "a job starts after its deadline",
        find: "if (remaining !== undefined && remaining <= 0) {",
        replace: "if (remaining !== undefined && remaining <= -1e12) {",
      },
      {
        file: JOB_CALL,
        what: "a job is not stopped at its deadline",
        find: ": Effect.timeoutOption(ran, Duration.millis(remaining));",
        replace: ": Effect.asSome(ran);",
      },
      {
        file: JOB_CALL,
        what: "an input the schema refused reaches the job",
        find: "if (result.issues !== undefined) {",
        replace: "if (result.issues === null) {",
      },
      {
        file: "src/serve/body.ts",
        what: "a body over the limit is read when its length is not declared",
        find: "if (size > most) {",
        replace: "if (size > most * 1e6) {",
      },
      {
        file: JOB_CALL,
        what: "a large output is sent inline",
        find: "if (bytes.length <= Limit.inlineAnswerBytes) {",
        replace: "if (bytes.length >= 0) {",
      },
    ],
  },
  {
    name: "the log",
    tests: ["test/log", "test/worker/log.test.ts", "test/serve/log.test.ts"],
    faults: [
      {
        file: SECRETS,
        what: "a secret in base64 is printed",
        find: "    look(standardBase64(view.bytes), base64);\n",
        replace: "",
      },
      {
        file: SECRETS,
        what: "an encoded secret is printed",
        find: "depth <= DEPTH; depth += 1",
        replace: "depth < 1; depth += 1",
      },
      {
        file: FAILURES,
        what: "the input of a call is printed",
        find: 'cutValues(text, call.input, "[input]")',
        replace: "text",
      },
      {
        file: FAILURES,
        what: "a step that ends the call is logged twice",
        find: "if (step === undefined || !steps.has(step)) {",
        replace: "if (step !== null) {",
      },
      {
        file: CONNECTION_LOG,
        what: "every failed try is a line",
        find: "if (reason === this.said && nowMs < this.silentUntilMs) {",
        replace: 'if (reason === "") {',
      },
      {
        file: WORKER,
        what: "a drain without a connection drops a result that waits",
        find: "(drainTimedOut || (running === 0 && !unansweredWork()))",
        replace: "(drainTimedOut || running === 0)",
      },
    ],
  },
  {
    name: "client",
    tests: ["test/client"],
    faults: [
      {
        file: HTTP,
        what: "a write without a key is sent twice",
        find: "  if (!safe) {\n    return false;\n  }",
        replace: "",
      },
      {
        file: HTTP,
        what: "the idempotency key of the caller is not used",
        find: 'typeof given === "string"',
        replace: 'typeof given === "number"',
      },
      {
        file: HTTP,
        what: "a request is tried once more than asked",
        find: "if (retry >= settings.maxRetries || !isRetryable(error, safe)) {",
        replace:
          "if (retry > settings.maxRetries || !isRetryable(error, safe)) {",
      },
      {
        file: HTTP,
        what: "Retry-After is read as milliseconds",
        find: "Math.ceil(seconds * 1000)",
        replace: "Math.ceil(seconds)",
      },
      {
        file: HTTP,
        what: "a wait longer than the limit is waited for",
        find: "return error.retryAfterMs <= settings.maxDelayMs",
        replace: "return error.retryAfterMs <= 1e12",
      },
      {
        file: HTTP,
        what: "an id with a slash goes to another route",
        find: "return encodeURIComponent(String(value));",
        replace: "return String(value);",
      },
      {
        file: "src/client/path-value.ts",
        what: "a request with an empty id is sent",
        find: 'if (value === "") {',
        replace: 'if (value === "none") {',
      },
      {
        file: HTTP,
        what: "a rate limited request is not tried again",
        find: "if (error.status === 429) {",
        replace: "if (error.status === 430) {",
      },
      {
        file: HTTP,
        what: "an unavailable API is not tried again",
        find: "500, 502, 503, 504,",
        replace: "500, 502, 504,",
      },
      {
        file: HTTP,
        what: "a 502 of a proxy is not tried again",
        find: "500, 502, 503, 504,",
        replace: "500, 503, 504,",
      },
      {
        file: HTTP,
        what: "a write that is no POST is sent twice without a key",
        find: 'new Set(["GET", "HEAD"])',
        replace: 'new Set(["GET", "HEAD", "PUT", "DELETE"])',
      },
      {
        file: HTTP,
        what: "a request with a blank idempotency key is sent",
        find: "if (blank !== undefined) {",
        replace: "if (blank === null) {",
      },
      {
        file: HTTP,
        what: "the error of a request that was sent once says it was sent again",
        find: "retries === 0",
        replace: "retries < 0",
      },
      {
        file: HTTP,
        what: "the error does not carry the request id",
        find: "      requestId: request_id,\n",
        replace: "",
      },
      {
        file: PARSER,
        what: "an event of several data lines loses its line breaks",
        find: 'data: data.join("\\n")',
        replace: 'data: data.join("")',
      },
      {
        file: PARSER,
        what: "a CRLF cut between two pieces ends two lines",
        find: 'afterCr = piece.endsWith("\\r");',
        replace: "afterCr = false;",
      },
      {
        file: "src/client/path-value.ts",
        what: "an id is not checked before it goes into a path",
        find: "if (ONLY_DOTS.test(value)) {",
        replace: "if (value === ONLY_DOTS.source) {",
      },
      {
        file: "src/client/network-error.ts",
        what: "an error of the network does not say why on Node",
        find: "error.cause ??",
        replace: "undefined ??",
      },
      {
        file: "src/client/network-error.ts",
        what: "a kept cause is not cleaned",
        find: "? cause : copyWithout(cause, known, 0)",
        replace: "? cause : cause",
      },
      {
        file: "src/client/run-promise.ts",
        what: "the stack of an error shows Effect in place of the caller",
        find: "    ? atCaller(error, caller)\n",
        replace: "    ? error\n",
      },
      {
        file: SSE,
        what: "a stream that was refused looks empty",
        find: "if (response.status < 200 || response.status >= 300) {",
        replace: "if (response.status < 200) {",
      },
      {
        file: "src/composition/paginate.ts",
        what: "only the first page is given",
        find: "page.has_more === true && page.next_cursor !== undefined",
        replace: "page.has_more === false && page.next_cursor !== undefined",
      },
      {
        file: "src/composition/wait.ts",
        what: "waitForRun gives a run that has not ended",
        find: "if (isRunEnded(run.status)) {",
        replace: "if (!isRunEnded(run.status)) {",
      },
      {
        file: "src/composition/wait.ts",
        what: "waitForRun waits for ever",
        find: "if (left <= 0) {",
        replace: "if (left <= -1e12) {",
      },
      {
        file: "src/composition/wait.ts",
        what: "waitForRun sleeps past its timeout",
        find: "Math.min(pollMs, left)",
        replace: "pollMs",
      },
      {
        file: "src/composition/wait.ts",
        what: "waitForRun gives up a poll before its timeout",
        find: "if (left <= 0) {",
        replace: "if (left <= pollMs) {",
      },
      {
        file: "src/composition/trigger-and-wait.ts",
        what: "a held trigger waits for a run that is not there",
        find: 'if (triggered.id === undefined || triggered.id === "") {',
        replace: "if (triggered.id === null) {",
      },
      {
        file: SUBSCRIBE,
        what: "subscribe goes on after the run has ended",
        find: "if (isRunEnded(run.status)) {",
        replace: "if (run.status === undefined) {",
      },
      {
        file: SUBSCRIBE,
        what: "a message that says the run has ended does not end the stream",
        find: "if (!ENDED.has(message.status)) {",
        replace: "if (message.status !== undefined) {",
      },
      {
        file: SUBSCRIBE,
        what: "a status change that comes twice is given twice",
        find: "return isNew;",
        replace: "return true;",
      },
      {
        file: "src/client/sse.ts",
        what: "the new status is not read from the event of the server",
        find: "message.type === STATUS_CHANGE && to !== undefined",
        replace: "message.type === STATUS_CHANGE && to === undefined",
      },
      {
        file: "src/client/http.ts",
        what: "a key whose first request is at work is given up",
        find: "    isKeyBusy(error) ||\n",
        replace: "",
      },
      {
        file: "src/plain-http.ts",
        what: "plain http is taken without allowHttp",
        find: "(allowHttp || isLocal(url))",
        replace: "true",
      },
      {
        file: SUBSCRIBE,
        what: "the pause before a stream is opened again does not grow",
        find: "memory.pauses += 1;",
        replace: "memory.pauses += 0;",
      },
      {
        file: SUBSCRIBE,
        what: "a message does not set the pause back",
        find: "      memory.pauses = 0;\n",
        replace: "",
      },
      {
        file: SUBSCRIBE,
        what: "Retry-After of a stream is not waited for",
        find: "memory.retryAfterMs = error.retryAfterMs ?? 0;",
        replace: "memory.retryAfterMs = 0;",
      },
      {
        file: SUBSCRIBE,
        what: "a status that was read is given again by the stream",
        find: "return !isRepeated;",
        replace: "return true;",
      },
      {
        file: SUBSCRIBE,
        what: "subscribe never gives up",
        find: "memory.failures >= limit",
        replace: "memory.failures >= limit * 1e6",
      },
      {
        file: SUBSCRIBE,
        what: "a stream that opens does not start the count of failures again",
        find: "      memory.failures = 0;\n",
        replace: "",
      },
      {
        file: SUBSCRIBE,
        what: "a run that had ended gives no message",
        find: "? Stream.fromIterable(yield* readRun)\n",
        replace: "? Stream.succeed(END)\n",
      },
    ],
  },
  {
    name: "typed calls",
    tests: ["test/trigger"],
    faults: [
      {
        file: "src/trigger/many.ts",
        what: "triggerMany says that an input with a 408 has no run",
        find: "    status !== 408 &&\n",
        replace: "",
      },
      {
        file: "src/client/idempotency-key.ts",
        what: "a blank idempotency key is a key",
        find: 'key.trim() !== ""',
        replace: 'key !== "none"',
      },
    ],
  },
  {
    name: "register",
    tests: ["test/register-app.test.ts"],
    faults: [
      {
        file: "src/register/diff.ts",
        what: "a field that left a schedule in the code stays",
        find: "payload: wanted.payload ?? null",
        replace: "payload: wanted.payload ?? schedule.payload",
      },
      {
        file: "src/register/diff.ts",
        what: "an empty input of a schedule is taken for none",
        find: '(key === "payload" ? wanted === null : isEmpty(wanted))',
        replace: "isEmpty(wanted)",
      },
      {
        file: "src/register/core.ts",
        what: "a job of another environment is updated",
        find: "environmentId === undefined || each.environment_id === environmentId",
        replace: "true",
      },
      {
        file: "src/register/core.ts",
        what: "the environment of the key is not the one of the jobs",
        find: "const environment = environmentId ?? me.environment_id;",
        replace: "const environment = environmentId;",
      },
    ],
  },
];
