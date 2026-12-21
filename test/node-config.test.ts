import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunId } from "../src/client/ids";
import type { FetchLike } from "../src/client/promise";
import {
  createClientFromConfigFile,
  findStraitConfigFile,
  loadStraitConfig,
} from "../src/node/index";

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

  test("loadStraitConfig loads strait.json and takes the key from the environment", async () => {
    const directory = await createTempDir();
    const { env } = process;
    process.env = { ...env, STRAIT_API_KEY: "key_from_env" };

    try {
      await writeFile(
        join(directory, "strait.json"),
        JSON.stringify({
          project: { id: "proj_1" },
          sdk: { base_url: "https://api.strait.dev/", timeout_ms: 5000 },
        })
      );

      const loaded = await loadStraitConfig({
        cwd: directory,
        envOverrides: false,
      });
      expect(loaded).toEqual({
        baseUrl: "https://api.strait.dev/",
        apiKey: "key_from_env",
        timeoutMs: 5000,
      });
    } finally {
      process.env = env;
    }
  });

  test("loadStraitConfig applies STRAIT_API_URL and STRAIT_TIMEOUT_MS over strait.json", async () => {
    const directory = await createTempDir();
    const { env } = process;
    process.env = {
      ...env,
      STRAIT_API_URL: "https://env.example.com",
      STRAIT_BASE_URL: "https://older-name.example.com",
      STRAIT_API_KEY: "env_key",
      STRAIT_TIMEOUT_MS: "9000",
    };

    try {
      await writeFile(
        join(directory, "strait.json"),
        JSON.stringify({
          sdk: { base_url: "https://file.example.com", timeout_ms: 5000 },
        })
      );

      const loaded = await loadStraitConfig({ cwd: directory });
      expect(loaded).toEqual({
        baseUrl: "https://env.example.com",
        apiKey: "env_key",
        timeoutMs: 9000,
      });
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

  test("createClientFromConfigFile makes a v2 client from strait.json", async () => {
    const directory = await createTempDir();
    const { env } = process;
    process.env = { ...env, STRAIT_API_KEY: "rt_123" };
    delete process.env.STRAIT_API_URL;
    delete process.env.STRAIT_BASE_URL;

    try {
      await writeFile(
        join(directory, "strait.json"),
        JSON.stringify({ sdk: { base_url: "https://strait.dev/" } })
      );

      let capturedUrl = "";
      let capturedAuthorization = "";
      const fetchImpl: FetchLike = (input, init) => {
        capturedUrl = input instanceof Request ? input.url : String(input);
        capturedAuthorization =
          new Headers(
            input instanceof Request ? input.headers : init?.headers
          ).get("authorization") ?? "";
        return Promise.resolve(
          new Response(JSON.stringify({ status: "ok" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        );
      };

      const client = await createClientFromConfigFile({
        cwd: directory,
        fetch: fetchImpl,
      });
      const response = await client.sdk.heartbeat({
        path: { run_id: RunId("run-1") },
      });

      expect(response).toEqual({ status: "ok" });
      expect(capturedUrl).toBe(
        "https://strait.dev/v2/sdk/runs/run-1/heartbeat"
      );
      expect(capturedAuthorization).toBe("Bearer rt_123");
    } finally {
      process.env = env;
    }
  });
});
