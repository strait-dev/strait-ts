import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json";
import type { FetchLike } from "../src/client/promise";
import type { Recording } from "../src/node/recording";
import { createRecordingFetch, createReplayFetch } from "../src/node/recording";

const PLANTED = /planted|whsec_answer/u;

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
    await expect(replayFetch("https://api.test")).rejects.toMatchObject({
      code: "strait.replay_exhausted",
    });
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
    ).rejects.toMatchObject({ code: "strait.replay_mismatch" });
    // The request that did not match keeps its place: the right one still gets the answer.
    expect((await replayFetch("https://api.test/jobs")).status).toBe(200);
  });
});

describe("saveToFile", () => {
  test("writes the recording as JSON that createReplayFetch plays back", async () => {
    const dir = await mkdtemp(join(tmpdir(), "strait-recording-"));
    const file = join(dir, "jobs.json");
    const { fetch, saveToFile } = createRecordingFetch(() =>
      Promise.resolve(Response.json({ jobs: [] }, { status: 200 }))
    );
    await fetch("https://api.test/jobs", {
      method: "POST",
      body: '{"slug":"a"}',
    });
    await saveToFile(file);
    const saved = JSON.parse(await readFile(file, "utf8")) as Recording;
    expect(saved.metadata.sdkVersion).toBe(pkg.version);
    expect(saved.interactions[0]?.request.body).toEqual({ slug: "a" });
    const replayed = await createReplayFetch(saved, { strict: true })(
      "https://api.test/jobs",
      { method: "POST" }
    );
    expect(await replayed.json()).toEqual({ jobs: [] });
    await rm(dir, { recursive: true, force: true });
  });

  test("records no key, cookie, run token or signing secret", async () => {
    const { fetch, getRecording } = createRecordingFetch(() =>
      Promise.resolve(
        Response.json(
          { data: [{ slug: "a", signing_secret: "whsec_answer" }] },
          { headers: { "set-cookie": "session=planted" } }
        )
      )
    );
    const init = {
      method: "POST",
      headers: {
        authorization: "Bearer strait_live_planted",
        "x-run-token": "token_planted",
        accept: "application/json",
      },
    };
    const text = JSON.stringify({
      slug: "a",
      endpoint_signing_secret: "whsec_planted",
    });
    await fetch("https://api.test/jobs", { ...init, body: text });
    await fetch("https://api.test/jobs", {
      ...init,
      body: new TextEncoder().encode(text),
    });

    const { interactions } = getRecording();
    expect(JSON.stringify(interactions)).not.toMatch(PLANTED);
    for (const { request, response } of interactions) {
      expect(request.headers.accept).toBe("application/json");
      expect(request.body).toEqual({
        slug: "a",
        endpoint_signing_secret: "[secret]",
      });
      expect(response.body).toEqual({
        data: [{ slug: "a", signing_secret: "[secret]" }],
      });
    }
  });

  test("a path that cannot be written rejects with strait.invalid_input", async () => {
    const { saveToFile } = createRecordingFetch(() =>
      Promise.resolve(new Response("ok"))
    );
    await expect(
      saveToFile(join(tmpdir(), "strait-no-such-folder", "x", "a.json"))
    ).rejects.toMatchObject({ code: "strait.invalid_input", field: "path" });
  });

  test("a failed base fetch rejects with its own error", async () => {
    const failure = new TypeError("network down");
    const { fetch, getRecording } = createRecordingFetch(() =>
      Promise.reject(failure)
    );
    await expect(fetch("https://api.test/jobs")).rejects.toBe(failure);
    expect(getRecording().interactions).toEqual([]);
  });
});
