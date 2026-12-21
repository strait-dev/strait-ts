import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createClientFromConfigFile,
  findStraitConfigFile,
  loadStraitConfig,
} from "../src/node/index";
import type { FetchLike } from "../src/runtime";

const tempDirs: string[] = [];

const createTempDir = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), "strait-ts-config-"));
  tempDirs.push(directory);
  return directory;
};

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

describe("node config helpers", () => {
  test("findStraitConfigFile discovers strait.json", async () => {
    const directory = await createTempDir();
    await writeFile(
      join(directory, "strait.json"),
      JSON.stringify({
        project: { id: "proj_1" },
        sdk: { base_url: "https://strait.dev" },
      })
    );

    const discovered = await findStraitConfigFile({ cwd: directory });
    expect(discovered).toBe(join(directory, "strait.json"));
  });

  test("findStraitConfigFile returns undefined when no config exists", async () => {
    const directory = await createTempDir();
    const discovered = await findStraitConfigFile({ cwd: directory });
    expect(discovered).toBeUndefined();
  });

  test("findStraitConfigFile uses explicit configPath", async () => {
    const directory = await createTempDir();
    await writeFile(
      join(directory, "custom.json"),
      JSON.stringify({ sdk: { base_url: "https://strait.dev" } })
    );

    const discovered = await findStraitConfigFile({
      cwd: directory,
      configPath: "custom.json",
    });
    expect(discovered).toBe(join(directory, "custom.json"));
  });

  test("loadStraitConfig loads strait.json and maps sdk fields", async () => {
    const directory = await createTempDir();
    const { env } = process;
    process.env = { ...env, STRAIT_API_KEY: "key_from_env" };

    try {
      await writeFile(
        join(directory, "strait.json"),
        JSON.stringify({
          project: { id: "proj_1" },
          sdk: {
            base_url: "https://api.strait.dev/",
            auth_type: "bearer",
            timeout_ms: 5000,
            debug: true,
          },
        })
      );

      const loaded = await loadStraitConfig({
        cwd: directory,
        envOverrides: false,
      });
      expect(loaded.baseUrl).toBe("https://api.strait.dev");
      expect(loaded.auth.type).toBe("bearer");
      expect(loaded.auth.token).toBe("key_from_env");
      expect(loaded.timeoutMs).toBe(5000);
      expect(loaded.debug).toBe(true);
    } finally {
      process.env = env;
    }
  });

  test("loadStraitConfig applies env overrides on top of strait.json", async () => {
    const directory = await createTempDir();
    const { env } = process;
    process.env = {
      ...env,
      STRAIT_BASE_URL: "https://env.example.com",
      STRAIT_API_KEY: "env_key",
      STRAIT_AUTH_TYPE: "runToken",
      STRAIT_TIMEOUT_MS: "9000",
      STRAIT_DEBUG: "true",
    };

    try {
      await writeFile(
        join(directory, "strait.json"),
        JSON.stringify({
          sdk: {
            base_url: "https://file.example.com",
            auth_type: "apiKey",
            timeout_ms: 5000,
          },
        })
      );

      const loaded = await loadStraitConfig({ cwd: directory });
      expect(loaded.baseUrl).toBe("https://env.example.com");
      expect(loaded.auth.type).toBe("runToken");
      expect(loaded.auth.token).toBe("env_key");
      expect(loaded.timeoutMs).toBe(9000);
      expect(loaded.debug).toBe(true);
    } finally {
      process.env = env;
    }
  });

  test("loadStraitConfig throws when no strait.json found", async () => {
    const directory = await createTempDir();
    await expect(loadStraitConfig({ cwd: directory })).rejects.toThrow(
      "No strait.json found"
    );
  });

  test("createClientFromConfigFile boots client using strait.json", async () => {
    const directory = await createTempDir();
    const { env } = process;
    process.env = { ...env, STRAIT_API_KEY: "rt_123" };

    try {
      await writeFile(
        join(directory, "strait.json"),
        JSON.stringify({
          sdk: {
            base_url: "https://strait.dev/",
            auth_type: "runToken",
          },
        })
      );

      let capturedUrl = "";
      let capturedRequest: RequestInit | undefined;

      const mockRunEvent = {
        id: "evt_1",
        created_at: "2026-01-01T00:00:00Z",
        message: "hello",
        run_id: "run-1",
        type: "log",
      };

      const fetchImpl: FetchLike = (input, init) => {
        capturedUrl = String(input);
        capturedRequest = init;
        return Promise.resolve(
          new Response(JSON.stringify(mockRunEvent), {
            status: 201,
            headers: { "Content-Type": "application/json" },
          })
        );
      };

      const client = await createClientFromConfigFile({
        cwd: directory,
        fetch: fetchImpl,
      });

      const response = await client.logRun({
        pathParams: { runID: "run-1" },
        body: { message: "hello" } as never,
        successStatus: [201],
      });

      expect(response).toEqual(mockRunEvent);
      expect(capturedUrl).toBe("https://strait.dev/sdk/v1/runs/run-1/log");
      expect(
        (capturedRequest?.headers as Record<string, string> | undefined)
          ?.Authorization
      ).toBe("Bearer rt_123");
    } finally {
      process.env = env;
    }
  });
});
