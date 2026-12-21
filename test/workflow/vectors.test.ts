import { describe, expect, test } from "bun:test";
import { Effect, Exit, Schema } from "effect";
import { Digest } from "effect/crypto";
import { Hex } from "effect/encoding";
import errorsFile from "../../contracts/protocol/workflow/v1/errors.json";
import limitsFile from "../../contracts/protocol/workflow/v1/limits.json";
import messagesFile from "../../contracts/protocol/workflow/v1/testdata/vectors/messages.json";
import keysFile from "../../contracts/protocol/workflow/v1/testdata/vectors/step-keys.json";
import { refusalDetail, saveActionOf } from "../../src/workflow/core/saver";
import { ErrorType } from "../../src/workflow/protocol/errors";
import {
  branchPath,
  hashedBytes,
  stepKey,
  validName,
} from "../../src/workflow/protocol/key";
import { Limits } from "../../src/workflow/protocol/limits";
import * as Wire from "../../src/workflow/protocol/wire";

const run = <A, E>(effect: Effect.Effect<A, E, Digest.Digest>) =>
  Effect.runPromise(effect.pipe(Effect.provide(Digest.layerWebCrypto)));

describe("step-keys.json", () => {
  test("SDK-096: every step key, hashed bytes and idempotency key of the vectors", async () => {
    expect(keysFile.keys.length).toBeGreaterThan(0);
    for (const entry of keysFile.keys) {
      const id = {
        branch: entry.branch,
        name: entry.step,
        counter: entry.counter,
      };
      expect(Hex.encode(hashedBytes(id))).toBe(entry.hashed);
      // biome-ignore lint/performance/noAwaitInLoops: one vector at a time, so a failure names its entry
      const key = await run(stepKey(id));
      expect(key).toBe(entry.key);
      expect(`${keysFile.run_idempotency_key}_${key}`).toBe(
        entry.idempotency_key
      );
      expect(validName(entry.step)).toBe(true);
    }
  });

  test("SDK-096: branch paths escape the group name and the label", () => {
    for (const entry of keysFile.branches) {
      expect(
        branchPath(
          { branch: entry.parent, name: entry.group, counter: entry.counter },
          entry.label
        )
      ).toBe(entry.branch);
    }
  });

  test("SDK-096: the names the protocol refuses", () => {
    for (const entry of keysFile.invalid_names) {
      expect(validName(entry.step)).toBe(false);
    }
  });
});

const decoders: Record<string, (body: unknown) => boolean> = {
  call: (body) => Exit.isSuccess(Schema.decodeUnknownExit(Wire.Call)(body)),
  "save-request": (body) =>
    Exit.isSuccess(Schema.decodeUnknownExit(Wire.SaveRequest)(body)),
  "save-reply": (body) =>
    Exit.isSuccess(Schema.decodeUnknownExit(Wire.SaveReply)(body)),
  "steps-page": (body) =>
    Exit.isSuccess(Schema.decodeUnknownExit(Wire.StepsPage)(body)),
  outcome: (body) =>
    Exit.isSuccess(Schema.decodeUnknownExit(Wire.Outcome)(body)),
  refusal: (body) =>
    Exit.isSuccess(Schema.decodeUnknownExit(Wire.Refusal)(body)),
  error: (body) =>
    Exit.isSuccess(Schema.decodeUnknownExit(Wire.ErrorAnswer)(body)),
  "register-request": (body) =>
    Exit.isSuccess(Schema.decodeUnknownExit(Wire.RegisterRequest)(body)),
  "register-reply": (body) =>
    Exit.isSuccess(Schema.decodeUnknownExit(Wire.RegisterReply)(body)),
};

const accepts = (schema: string, body: unknown): boolean => {
  const decode = decoders[schema];
  if (decode === undefined) {
    throw new Error(`no schema ${schema}`);
  }
  return decode(body);
};

describe("messages.json", () => {
  test("WFL-231: the schemas of the SDK accept every valid message", () => {
    for (const entry of messagesFile.valid) {
      expect({
        name: entry.name,
        accepted: accepts(entry.schema, entry.body),
      }).toEqual({
        name: entry.name,
        accepted: true,
      });
    }
  });

  test("WFL-231: the schemas of the SDK refuse every invalid message", () => {
    for (const entry of messagesFile.invalid) {
      expect({
        name: entry.name,
        accepted: accepts(entry.schema, entry.body),
      }).toEqual({
        name: entry.name,
        accepted: false,
      });
    }
  });
});

describe("limits.json and errors.json", () => {
  test("the limits of the client are those of limits.json", () => {
    const want: Record<string, number> = {
      inline_bytes: Limits.inlineBytes,
      inline_bytes_max: Limits.inlineBytesMax,
      value_bytes: Limits.valueBytes,
      error_bytes: Limits.errorBytes,
      save_request_bytes: Limits.saveRequestBytes,
      save_request_steps: Limits.saveRequestSteps,
      saves_in_flight: Limits.savesInFlight,
      call_bytes: Limits.callBytes,
      branches_max: Limits.branchesMax,
      name_characters: Limits.nameCharacters,
      branch_path_bytes: Limits.branchPathBytes,
      event_key_characters: Limits.eventKeyCharacters,
      code_version_characters: Limits.codeVersionCharacters,
      json_depth: Limits.jsonDepth,
      wait_ms: Limits.waitMs,
      signature_window_seconds: Limits.signatureWindowSeconds,
      duplicate_memory_seconds: Limits.duplicateMemorySeconds,
      save_retry_first_ms: Limits.saveRetryFirstMs,
      save_retry_most_ms: Limits.saveRetryMostMs,
      save_answer_timeout_ms: Limits.saveAnswerTimeoutMs,
    };
    const limits: Record<string, { value: number }> = limitsFile.limits;
    for (const [name, value] of Object.entries(want)) {
      expect({ name, value: limits[name]?.value }).toEqual({ name, value });
    }
  });

  const describeAction = (action: ReturnType<typeof saveActionOf>): string => {
    switch (action._tag) {
      case "Done":
        return "done";
      case "SendAgain":
        return "send the same save again";
      case "UploadAgain":
        return "upload the value again and save again, once; then end failed: strait.value_unavailable";
      default:
        return action.outcome.outcome === "failed"
          ? `end failed: ${action.outcome.error?.type}`
          : `end ${action.outcome.outcome}`;
    }
  };

  const answer = (code: string) => ({
    error: { code, message: "fake" },
    request_id: "req_1",
  });

  test("the saver does with each answer to a save what errors.json says", () => {
    for (const entry of errorsFile.save) {
      expect({
        code: entry.code,
        client: describeAction(saveActionOf(entry.status, answer(entry.code))),
      }).toEqual({
        code: entry.code,
        client: entry.client,
      });
    }
    const unknown: Record<number, string> = {
      401: "end stopped",
      403: "end stopped",
      404: "end stopped",
      409: "end stopped",
      410: "end stopped",
      408: "send the same save again",
      425: "send the same save again",
      429: "send the same save again",
      500: "send the same save again",
      502: "send the same save again",
      503: "send the same save again",
      400: "end failed: strait.protocol_error",
      418: "end failed: strait.protocol_error",
      422: "end failed: strait.protocol_error",
    };
    for (const [status, client] of Object.entries(unknown)) {
      expect(
        describeAction(saveActionOf(Number(status), answer("not_a_code")))
      ).toBe(client);
    }
  });

  test("a refused save says what Strait said: its message, the field and the request", () => {
    const action = saveActionOf(400, {
      error: {
        code: "bad_request",
        message: "has exactly one of ms, until, event and invoke",
        field: "steps[0].wait",
      },
      request_id: "req_7",
    });
    expect(action._tag === "End" ? action.outcome.error?.message : "").toBe(
      "Strait refused the save: bad_request (has exactly one of ms, until, event and invoke; field steps[0].wait; request req_7)"
    );
    const stop = saveActionOf(403, {
      error: { code: "forbidden", message: "the run is not yours" },
    });
    expect(stop._tag === "End" ? stop.outcome.message : "").toBe(
      "Strait refused the save: forbidden (the run is not yours)"
    );
    expect(refusalDetail({ error: { code: "bad_request" } })).toBe("");
    expect(refusalDetail("not an answer")).toBe("");
  });

  test("the detail of a refusal stays within the limit of a message", () => {
    const detail = refusalDetail({
      error: { code: "bad_request", message: "x".repeat(5000) },
    });
    // " (", at most 800 code points, ")".
    expect([...detail].length).toBeLessThanOrEqual(803);
    expect(detail.endsWith("...)")).toBe(true);
  });

  test("the error types of the client are those of errors.json", () => {
    const types: string[] = [...Object.values(ErrorType)];
    expect(types.sort()).toEqual(
      errorsFile.types.map((entry) => entry.type).sort()
    );
  });
});
