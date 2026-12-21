/**
 * Hand-typed mirrors of the messages defined in
 * {@link ../../proto/worker/v1/worker.proto}. These intentionally use
 * camelCase field names (idiomatic TypeScript) — the transport adapter is
 * responsible for mapping to/from the snake_case wire format.
 */

/** A task assigned by the server for the worker to execute. */
export type TaskAssignment = {
  readonly runId: string;
  readonly jobSlug: string;
  readonly queue: string;
  readonly payloadJson: Uint8Array;
  readonly timeoutSecs: number;
  readonly runTokenJwt: string;
  readonly hmacSignature: string;
  readonly hmacTimestamp: string;
  readonly metadata: Readonly<Record<string, string>>;
  /** Server-assigned id correlating this assignment across reconnects. */
  readonly assignmentId: string;
  /** Server-assigned delivery attempt (1-based, at-least-once delivery). */
  readonly attempt: number;
};

/** A request from the server to cancel an in-flight task. */
export type CancelTask = {
  readonly runId: string;
  readonly reason: string;
};

/** A generic acknowledgement message. */
export type Acknowledged = {
  readonly id: string;
};

/** A discriminated union of every message the server can push. */
export type ServerMessage =
  | { readonly kind: "task_assignment"; readonly value: TaskAssignment }
  | { readonly kind: "cancel_task"; readonly value: CancelTask }
  | { readonly kind: "ack"; readonly value: Acknowledged };

/** Snapshot of an in-flight task carried in the registration message. */
export type InFlightTask = {
  readonly runId: string;
  readonly status: "in_progress" | "completed" | "failed" | "abandoned";
  readonly errorMessage?: string | undefined;
  readonly outputJson?: Uint8Array | undefined;
  /** Echoes the server-assigned id so reconnect can be correlated. */
  readonly assignmentId?: string | undefined;
  /** Echoes the server-assigned delivery attempt. */
  readonly attempt?: number | undefined;
};

/** First message sent by the worker on connect (and reconnect). */
export type WorkerRegistration = {
  readonly workerId: string;
  readonly name: string;
  readonly queues: readonly string[];
  readonly jobSlugs: readonly string[];
  readonly sdkVersion: string;
  readonly sdkLanguage: string;
  readonly hostname: string;
  readonly slotsTotal: number;
  readonly slotsAvailable: number;
  readonly inFlightTasks: readonly InFlightTask[];
  readonly metadata: Readonly<Record<string, string>>;
};

/** Periodic liveness signal. */
export type Heartbeat = {
  readonly slotsAvailable: number;
  readonly timestampUnix: number;
};

/** Result message reported back to the server when a task finishes. */
export type TaskResult = {
  readonly runId: string;
  readonly status: "success" | "failed";
  readonly outputJson?: Uint8Array | undefined;
  readonly errorMessage?: string | undefined;
  readonly durationMs: number;
  /** Echoes the assignment id the server sent, for delivery correlation. */
  readonly assignmentId?: string | undefined;
  /** Echoes the delivery attempt the server sent. */
  readonly attempt?: number | undefined;
};

/** A single log line streamed from the task to the server. */
export type LogLine = {
  readonly runId: string;
  readonly level: string;
  readonly message: string;
  readonly timestampUnixMs: number;
};

/** Discriminated union of every message the worker can send. */
export type WorkerMessage =
  | { readonly kind: "registration"; readonly value: WorkerRegistration }
  | { readonly kind: "heartbeat"; readonly value: Heartbeat }
  | { readonly kind: "task_result"; readonly value: TaskResult }
  | { readonly kind: "log_line"; readonly value: LogLine }
  | { readonly kind: "ack"; readonly value: Acknowledged };

/**
 * Pluggable transport for the worker stream.
 *
 * Provides a duplex channel: the worker iterates {@link receive} for
 * server-pushed messages and calls {@link send} to push its own.
 * `close()` tears the channel down for both directions.
 */
export type WorkerTransport = {
  readonly send: (message: WorkerMessage) => Promise<void>;
  readonly receive: () => AsyncIterable<ServerMessage>;
  readonly close: () => Promise<void>;
};
