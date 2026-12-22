/**
 * What a worker says about its connection: one line when it is connected, a warning when it is not with the reason and
 * the next try, and a line when it is connected again. A reason that stays is said again only after growing intervals,
 * so a gateway that is down for a night does not fill the log.
 *
 * @module
 */
import type { Log } from "../log/logger";

/** After this long on one stream, a new loss is a new problem and is said at once. */
const STABLE_MS = 60_000;
const FIRST_SILENCE_MS = 10_000;
const LONGEST_SILENCE_MS = 600_000;

/** `250 ms`, `1.5 s`, `30 s`. */
const inWords = (ms: number): string =>
  ms < 1000 ? `${ms} ms` : `${Math.round(ms / 100) / 10} s`;

export interface ConnectionFacts {
  readonly address: string | undefined;
  readonly jobs: number;
  readonly queues: readonly string[];
  readonly slots: number;
  readonly tools: number;
  readonly workflows: number;
}

/** Why the last stream ended or never began, and when the worker tries again. */
export interface Loss {
  readonly nextTryMs: number;
  readonly nowMs: number;
  readonly reason: string;
}

const counted = (count: number, what: string): string =>
  `${count} ${what}${count === 1 ? "" : "s"}`;

export class ConnectionLog {
  /** Why the worker was not connected the last time, for the error it stops with. */
  lastReason: string | undefined;
  private readonly facts: ConnectionFacts;
  private readonly log: Log;
  private readonly to: string;
  private connectedAtMs: number | undefined;
  private said: string | undefined;
  private silentUntilMs = 0;
  private silenceMs = FIRST_SILENCE_MS;
  private readonly state: {
    everConnected: boolean;
    /** Whether a warning told of the loss, so that the end of it is told too. */
    warned: boolean;
  } = { everConnected: false, warned: false };

  constructor(log: Log, facts: ConnectionFacts) {
    this.log = log;
    this.facts = facts;
    this.to = facts.address ?? "the gateway";
  }

  connected(nowMs: number): void {
    const { address, queues, jobs, workflows, tools, slots } = this.facts;
    this.connectedAtMs = nowMs;
    if (!this.state.everConnected) {
      const serves = [
        `queues ${queues.join(", ") || "none"}`,
        counted(jobs, "job"),
        counted(workflows, "workflow"),
        ...(tools === 0 ? [] : [counted(tools, "tool")]),
        counted(slots, "slot"),
      ].join("; ");
      this.log({
        level: "info",
        event: "connected",
        message: `The worker is connected to ${this.to}: ${serves}`,
        address,
      });
    } else if (this.state.warned) {
      this.log({
        level: "info",
        event: "reconnected",
        message: `The worker is connected to ${this.to} again`,
        address,
      });
    }
    this.state.everConnected = true;
    this.state.warned = false;
  }

  lost({ reason, nowMs, nextTryMs }: Loss): void {
    const since = this.connectedAtMs;
    this.connectedAtMs = undefined;
    this.lastReason = reason;
    if (since !== undefined && nowMs - since >= STABLE_MS) {
      this.said = undefined;
    }
    if (reason === this.said && nowMs < this.silentUntilMs) {
      return;
    }
    this.silenceMs =
      reason === this.said
        ? Math.min(this.silenceMs * 2, LONGEST_SILENCE_MS)
        : FIRST_SILENCE_MS;
    this.said = reason;
    this.silentUntilMs = nowMs + this.silenceMs;
    this.state.warned = true;
    const what =
      since === undefined
        ? `The worker cannot connect to ${this.to}`
        : `The worker lost its connection to ${this.to}`;
    this.log({
      level: "warn",
      event: since === undefined ? "connect_failed" : "disconnected",
      message: `${what}: ${reason}. Next try in ${inWords(nextTryMs)}`,
      address: this.facts.address,
    });
  }
}
