/**
 * SDK-117 and SDK-118: `@strait/ts` is the Promise API and its declarations name no Effect type; the Effect API is
 * its own entry, `@strait/ts/effect`, and a bundle of the Promise entry leaves the Effect-only helpers out.
 *
 * The package is built once with the config of `tsdown.config.ts` into a temporary directory, so the checks read
 * the same `.d.ts` and `.js` files a user installs.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Effect, Schema } from "effect";
import { build } from "tsdown";
import type { PromiseDomains } from "../../src/client/_generated/domains";
import * as effectEntry from "../../src/effect/index";
import type { RunContext, Store, StraitClient } from "../../src/index";
import { createClient, defineJob, RunId } from "../../src/index";
import { detachedRunContext } from "../../src/job/promise";
import config from "../../tsdown.config";

const ROOT = resolve(import.meta.dir, "..", "..");

let out = "";

beforeAll(async () => {
  out = await mkdtemp(join(tmpdir(), "strait-entries-"));
  await build({ ...config, config: false, outDir: out, logLevel: "silent" });
}, 60_000);

afterAll(async () => {
  await rm(out, { recursive: true, force: true });
});

const JS_EXTENSION = /\.js$/u;
const EFFECT_IMPORT = /-> (?:effect|@effect\/)/u;
const COMMENT = /\/\*[\s\S]*?\*\//gu;
/** `import ... from "x"`, `export ... from "x"`, `import "x"` and `import("x")`. */
const SPECIFIER =
  /(?:(?:import|export)\s[^"';]*?from\s*|import\s*\(?\s*)["'](?<specifier>[^"']+)["']/gu;

/** Every package a declaration file and the files it imports name, by file. */
const packagesOf = (entry: string): readonly string[] => {
  const seen = new Set<string>();
  const found: string[] = [];
  const queue = [resolve(out, entry)];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    const text = readFileSync(file, "utf8").replace(COMMENT, "");
    for (const match of text.matchAll(SPECIFIER)) {
      const specifier = match.groups?.specifier ?? "";
      if (specifier.startsWith(".")) {
        const base = resolve(dirname(file), specifier);
        const target = [
          base,
          `${base}.d.ts`,
          base.replace(JS_EXTENSION, ".d.ts"),
        ]
          .filter((candidate) => candidate.endsWith(".d.ts"))
          .find((candidate) => existsSync(candidate));
        if (target === undefined) {
          throw new Error(`${file} imports ${specifier}, which is not built`);
        }
        queue.push(target);
      } else {
        found.push(`${file.slice(out.length + 1)} -> ${specifier}`);
      }
    }
  }
  return found;
};

const isEffect = (line: string): boolean => EFFECT_IMPORT.test(line);

/** The entries a user of the Promise API imports. */
const PROMISE_ENTRIES = [
  "index.d.ts",
  "api.d.ts",
  "browser-route/index.d.ts",
  "serve/index.d.ts",
  "serve/cloudflare.d.ts",
  "serve/express.d.ts",
  "serve/fastify.d.ts",
  "serve/lambda.d.ts",
  "serve/next-pages.d.ts",
  "serve/sveltekit.d.ts",
  "node/index.d.ts",
  "ai/index.d.ts",
  "otel.d.ts",
  "testing/index.d.ts",
];

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
type Returns<F> = F extends (...args: never[]) => infer R ? R : never;
type MethodReturns<T> = {
  readonly [K in keyof T]: Returns<T[K]>;
}[keyof T];
type DomainReturns = {
  readonly [D in keyof PromiseDomains]: MethodReturns<PromiseDomains[D]>;
}[keyof PromiseDomains];
type ContextReturns = MethodReturns<RunContext>;

/** Compiles only when `T` is `true`. */
const assertType = <T extends true>(): T | undefined => undefined;

describe("SDK-117: Async API users never need to import Effect", () => {
  test("SDK-117: Public types do not leak Effect types: no declaration of the Promise entries imports effect", () => {
    for (const entry of PROMISE_ENTRIES) {
      expect({ entry, effect: packagesOf(entry).filter(isEffect) }).toEqual({
        entry,
        effect: [],
      });
    }
    // The walk does see Effect where it is: the Effect entry names it.
    expect(packagesOf("effect/index.d.ts").some(isEffect)).toBe(true);
  });

  test("SDK-117: every method of the Promise client and the run context gives a Promise, never an Effect", async () => {
    assertType<Equal<[DomainReturns] extends [Promise<unknown>] ? 1 : 0, 1>>();
    assertType<
      Equal<
        [Returns<StraitClient["waitForRun"]>] extends [Promise<unknown>]
          ? 1
          : 0,
        1
      >
    >();
    assertType<
      Equal<
        [Extract<ContextReturns, Effect.Effect<unknown, unknown, unknown>>],
        [never]
      >
    >();
    assertType<
      Equal<
        [MethodReturns<Store<unknown>>] extends [Promise<unknown>] ? 1 : 0,
        1
      >
    >();

    const client = createClient({
      apiUrl: "https://api.strait.invalid",
      apiKey: "strait_test",
      fetch: () =>
        Promise.resolve(
          Response.json({ data: [], has_more: false }, { status: 200 })
        ),
    });
    const listed = client.runs.list();
    expect(listed).toBeInstanceOf(Promise);
    expect(await listed).toEqual({ data: [], has_more: false });
  });

  test("SDK-117: a job of @strait/ts runs an async handler with a Promise run context", async () => {
    const promiseOnly = defineJob(
      { slug: "promise-only", input: Schema.Struct({ name: Schema.String }) },
      async (input, ctx) => {
        await ctx.data.set("seen", input.name);
        return { hello: input.name, seen: await ctx.data.get("seen") };
      }
    );
    const detached = detachedRunContext({
      runId: RunId("run_entries"),
      attempt: 1,
    });
    await expect(promiseOnly.run({ name: "Ada" }, detached)).resolves.toEqual({
      hello: "Ada",
      seen: "Ada",
    });
  });
});

describe("SDK-118: Effect API import path is the effect entry", () => {
  test("SDK-118: package.json maps @strait/ts/effect to its own built entry", () => {
    const pkg = JSON.parse(
      readFileSync(join(ROOT, "package.json"), "utf8")
    ) as {
      readonly exports: Readonly<
        Record<string, Readonly<Record<string, string>>>
      >;
    };
    expect(pkg.exports["./effect"]).toEqual({
      types: "./dist/effect/index.d.ts",
      bun: "./src/effect/index.ts",
      import: "./dist/effect/index.js",
    });
    expect(existsSync(join(out, "effect", "index.js"))).toBe(true);
    expect(existsSync(join(out, "effect", "index.d.ts"))).toBe(true);
  });

  test("SDK-118: defineJob of @strait/ts/effect takes an Effect handler and runJob runs it on a run API", async () => {
    const job = effectEntry.defineJob(
      { slug: "effect-entry", input: Schema.Struct({ n: Schema.Number }) },
      (input, ctx) =>
        Effect.gen(function* () {
          yield* ctx.data.set("n", input.n);
          return { doubled: input.n * 2 };
        })
    );
    const program = Effect.gen(function* () {
      const memory = yield* effectEntry.makeMemoryRunApi({
        runId: RunId("run_effect"),
      });
      const outcome = yield* effectEntry.runJob(job, { n: 21 }, memory.api, {
        runId: RunId("run_effect"),
        attempt: 1,
      });
      return outcome;
    });
    const outcome = await Effect.runPromise(program);
    expect(outcome).toEqual({ kind: "completed", output: { doubled: 42 } });
  });
});

/** Markers of the Effect-only helpers: the keys of the Effect services and the names of Effect-only functions. */
const EFFECT_ONLY = [
  "@strait/ts/job/run-api/RunApi",
  "@strait/ts/client/client/StraitClient",
  "clientLayer",
  "httpRunApiLayer",
  "defineEffectJob",
  "effectSchema",
];

const bundle = async (name: string, code: string): Promise<string> => {
  const file = join(out, `${name}.consumer.ts`);
  await writeFile(file, code, "utf8");
  const result = await globalThis.Bun.build({
    entrypoints: [file],
    target: "node",
    minify: false,
    external: ["effect", "effect/*", "@effect/*", "ai", "@ai-sdk/*", "yaml"],
  });
  if (!result.success) {
    throw new Error(result.logs.map(String).join("\n"));
  }
  const [output] = result.outputs;
  return output === undefined ? "" : output.text();
};

describe("SDK-118: Entry works under tree-shaking", () => {
  test("SDK-118: async entry does not pull the Effect-only helpers", async () => {
    const index = JSON.stringify(join(out, "index.js"));
    const client = await bundle(
      "client",
      `import { createClient } from ${index};\nconsole.log(createClient);`
    );
    const jobs = await bundle(
      "jobs",
      `import { defineJob, serve, definePipeline } from ${index};\nconsole.log(defineJob, serve, definePipeline);`
    );
    const everything = await bundle(
      "everything",
      `import * as strait from ${index};\nconsole.log(strait);`
    );
    for (const text of [client, jobs, everything]) {
      expect(EFFECT_ONLY.filter((marker) => text.includes(marker))).toEqual([]);
    }
    // The client alone leaves the job runtime out too.
    expect(client.length).toBeLessThan(jobs.length);
  });

  test("SDK-118: the effect entry bundles with its helpers", async () => {
    const effect = JSON.stringify(join(out, "effect", "index.js"));
    const text = await bundle(
      "effect",
      `import { clientLayer, defineJob, httpRunApiLayer, RunApi } from ${effect};\nconsole.log(clientLayer, defineJob, httpRunApiLayer, RunApi);`
    );
    expect(text).toContain("@strait/ts/job/run-api/RunApi");
    expect(text).toContain("defineEffectJob");
  });
});
