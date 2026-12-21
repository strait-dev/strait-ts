import { describe, expect, test } from "bun:test";
import type { FetchLike } from "../src/client/promise";
import { createRecordingFetch, createReplayFetch } from "../src/node/recording";

describe("createRecordingFetch", () => {
  test("records request method and URL", async () => {
    const baseFetch: FetchLike = () =>
      Promise.resolve(new Response("ok", { status: 200 }));

    const { fetch, getRecording } = createRecordingFetch(baseFetch);
    await fetch("https://api.test/jobs", { method: "POST" });

    const recording = getRecording();
    expect(recording.interactions).toHaveLength(1);
    expect(recording.interactions[0]?.request.method).toBe("POST");
    expect(recording.interactions[0]?.request.url).toBe(
      "https://api.test/jobs"
    );
  });

  test("records response status and body", async () => {
    const baseFetch: FetchLike = () =>
      Promise.resolve(
        new Response(JSON.stringify({ id: "job_1" }), { status: 201 })
      );

    const { fetch, getRecording } = createRecordingFetch(baseFetch);
    await fetch("https://api.test/jobs");

    const recording = getRecording();
    expect(recording.interactions[0]?.response.status).toBe(201);
    expect(recording.interactions[0]?.response.body).toEqual({ id: "job_1" });
  });

  test("getRecording returns all captured interactions", async () => {
    const baseFetch: FetchLike = () =>
      Promise.resolve(new Response("ok", { status: 200 }));

    const { fetch, getRecording } = createRecordingFetch(baseFetch);
    await fetch("https://api.test/a");
    await fetch("https://api.test/b");
    await fetch("https://api.test/c");

    expect(getRecording().interactions).toHaveLength(3);
  });

  test("original response is still usable after recording", async () => {
    const baseFetch: FetchLike = () =>
      Promise.resolve(
        new Response(JSON.stringify({ data: true }), { status: 200 })
      );

    const { fetch } = createRecordingFetch(baseFetch);
    const response = await fetch("https://api.test/data");
    const body = await response.json();
    expect(body).toEqual({ data: true });
  });

  test("recording metadata includes sdkVersion", () => {
    const baseFetch: FetchLike = () => Promise.resolve(new Response("ok"));

    const { getRecording } = createRecordingFetch(baseFetch);
    const recording = getRecording();
    expect(recording.metadata.sdkVersion).toBeDefined();
    expect(recording.metadata.capturedAt).toBeDefined();
  });
});

describe("createReplayFetch", () => {
  test("replays recorded response in order", async () => {
    const recording = {
      interactions: [
        {
          request: { method: "GET", url: "https://api.test/a", headers: {} },
          response: { status: 200, headers: {}, body: { a: true } },
          durationMs: 10,
        },
        {
          request: { method: "GET", url: "https://api.test/b", headers: {} },
          response: { status: 201, headers: {}, body: { b: true } },
          durationMs: 5,
        },
      ],
      metadata: { capturedAt: "2026-01-01", sdkVersion: "0.1.2" },
    };

    const replayFetch = createReplayFetch(recording);

    const r1 = await replayFetch("https://api.test/a");
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ a: true });

    const r2 = await replayFetch("https://api.test/b");
    expect(r2.status).toBe(201);
    expect(await r2.json()).toEqual({ b: true });
  });

  test("throws when replay exhausted", async () => {
    const recording = {
      interactions: [],
      metadata: { capturedAt: "2026-01-01", sdkVersion: "0.1.2" },
    };

    const replayFetch = createReplayFetch(recording);
    await expect(replayFetch("https://api.test")).rejects.toThrow(
      "Replay exhausted"
    );
  });

  test("strict mode rejects mismatched method/URL", async () => {
    const recording = {
      interactions: [
        {
          request: {
            method: "GET",
            url: "https://api.test/jobs",
            headers: {},
          },
          response: { status: 200, headers: {}, body: {} },
          durationMs: 10,
        },
      ],
      metadata: { capturedAt: "2026-01-01", sdkVersion: "0.1.2" },
    };

    const replayFetch = createReplayFetch(recording, { strict: true });

    await expect(
      replayFetch("https://api.test/wrong", { method: "POST" })
    ).rejects.toThrow("Replay mismatch");
  });
});
