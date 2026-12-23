/**
 * Fails when a public export of `@strait/ts` has no TSDoc or no example, or when an example does not compile.
 *
 *   bun run build && bun run check:docs
 *
 * It reads what a user installs: for each entry of `package.json` `exports`, the built declaration file, and each
 * name that file exports, followed through the shared chunks to its declaration. A declaration passes when a TSDoc
 * comment with an `@example` stands right before it.
 *
 * Then every example is compiled by tsgo (TypeScript 7, `tsc`) as a module of its own, with `@strait/ts` and its
 * subpaths mapped to the sources and the strict options of the package. An example may use the names of
 * {@link PRELUDE} without declaring them, may import its own jobs from `./jobs` (also written `../../jobs` or
 * `$lib/jobs`), a module of sample jobs, or its own app from `./app`, and may import any package the SDK installs for development, such as
 * `@ai-sdk/openai`. With `--json` it prints every export and its examples instead.
 *
 * The guides a coding agent reads are checked the same way: every ` ```ts ` block of `AGENTS.md`, `README.md` and
 * `docs/*.md` compiles. A block that is only a fragment is fenced ` ```ts fragment ` and is not compiled.
 *
 * @module
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, FileSystem, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/**
 * Why the check failed. Every code says what to fix.
 *
 * @example
 * ```ts
 * const error = CheckDocsError.make({ code: "docs.not_built", message: "Run bun run build first." });
 * ```
 */
export class CheckDocsError extends Schema.TaggedError<
  CheckDocsError,
  { readonly brand: unique symbol }
>()("CheckDocsError", {
  code: Schema.Literals([
    "docs.not_built",
    "docs.unresolved",
    "docs.missing",
    "docs.example_error",
    "docs.compiler_failed",
  ]),
  message: Schema.String,
}) {}

/**
 * Exports that need no example of their own, with the reason.
 *
 * @example
 * ```ts
 * const reason = EXEMPT.get("Api");
 * ```
 */
export const EXEMPT: ReadonlyMap<string, string> = new Map([
  [
    "Api",
    "a namespace of the generated types: its module says what it is, and each type carries the description of its schema",
  ],
]);

/** The entry of the generated types of the REST API: its types carry the descriptions of their schemas, no example. */
const GENERATED_ENTRY = "./api";

/**
 * One public export: the entry that exports it, its name, where it is declared, and its examples.
 *
 * @example
 * ```ts
 * const item: DocItem = { entry: ".", name: "createClient", file: "dist/promise.d.ts", doc: "", examples: [] };
 * ```
 */
export interface DocItem {
  readonly doc: string | undefined;
  readonly entry: string;
  readonly examples: readonly string[];
  readonly file: string;
  readonly name: string;
}

/** Where a name comes from: a file and the local name in it, or `export:<name>` for a name the file exports. */
interface Binding {
  readonly file: string;
  readonly name: string;
}

/** The built declaration files, by absolute path. */
type Files = ReadonlyMap<string, string>;

const PackageJson = Schema.Struct({
  exports: Schema.Record(
    Schema.String,
    Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)])
  ),
});
const decodePackage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PackageJson)
);
const encodeJson = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
);

const COMMENT_OR_STRING = /\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"/gu;
const NAMED =
  /^export\s+(?:type\s+)?\{(?<names>[^}]*)\}(?:\s*from\s*"(?<from>[^"]+)")?/gmu;
const STAR = /^export\s+\*\s+from\s*"(?<from>[^"]+)"/gmu;
const IMPORT =
  /^import\s+(?:type\s+)?\{(?<names>[^}]*)\}\s*from\s*"(?<from>[^"]+)"/gmu;
const DIRECT =
  /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:const|let|var|function|class|interface|type|enum|namespace)\s+(?<name>[\w$]+)/gmu;
const EXAMPLE = /@example\s*```(?:ts|typescript)\n(?<code>[\s\S]*?)```/gu;
const LEADING_STAR = /^\s*\* ?/gmu;
const JS_EXTENSION = /\.js$/u;
const TYPE_PREFIX = /^type\s+/u;
const AS = /\s+as\s+/u;
const DOLLAR = /\$/gu;
const OWN_JOBS = /from "(?:(?:\.\.?\/)+|\$lib\/|@\/)(?:src\/)?jobs"/gu;
const OWN_WORKFLOWS =
  /from "(?:(?:\.\.?\/)+|\$lib\/|@\/)(?:src\/)?workflows"/gu;
const OWN_APP = /from "(?:(?:\.\.?\/)+|\$lib\/|@\/)(?:src\/)?app"/gu;
const COMPILER_ERROR =
  /(?<file>example-\d+\.ts|app\.ts|jobs\.ts|workflows\.ts|prelude\.d\.ts)\((?<at>\d+,\d+)\): (?<message>.*)/u;

const unresolved = (message: string) =>
  CheckDocsError.make({ code: "docs.unresolved", message });

/** The text of a file with comments blanked, so a pattern never matches inside them. */
const codeOf = (files: Files, file: string): string =>
  (files.get(file) ?? "").replace(COMMENT_OR_STRING, (match) =>
    match.startsWith('"') ? match : " ".repeat(match.length)
  );

const specifiers = (
  names: string
): ReadonlyArray<{ readonly local: string; readonly exported: string }> =>
  names
    .split(",")
    .map((part) => part.trim().replace(TYPE_PREFIX, ""))
    .filter((part) => part.length > 0)
    .map((part) => {
      const [local = part, exported = local] = part
        .split(AS)
        .map((name) => name.trim());
      return { local, exported };
    });

const target = Effect.fnUntraced(function* (
  files: Files,
  path: Path.Path,
  from: string,
  file: string
) {
  const base = path.resolve(path.dirname(file), from);
  const found = [
    base.replace(JS_EXTENSION, ".d.ts"),
    `${base}.d.ts`,
    path.join(base, "index.d.ts"),
  ].find((candidate) => files.has(candidate));
  if (found === undefined) {
    return yield* unresolved(
      `${file} imports ${from}, which is not built. Run bun run build.`
    );
  }
  return found;
});

/** The names a declaration file exports, each with the file and the local name it comes from. */
const exportsOf = Effect.fnUntraced(function* (
  files: Files,
  path: Path.Path,
  file: string
): Effect.fn.Return<ReadonlyMap<string, Binding>, CheckDocsError> {
  const code = codeOf(files, file);
  const found = new Map<string, Binding>();
  for (const match of code.matchAll(DIRECT)) {
    const name = match.groups?.name ?? "";
    found.set(name, { file, name });
  }
  for (const match of code.matchAll(NAMED)) {
    const from = match.groups?.from;
    const source =
      from === undefined ? file : yield* target(files, path, from, file);
    for (const { local, exported } of specifiers(match.groups?.names ?? "")) {
      found.set(exported, {
        file: source,
        name: from === undefined ? local : `export:${local}`,
      });
    }
  }
  for (const match of code.matchAll(STAR)) {
    const from = yield* target(files, path, match.groups?.from ?? "", file);
    for (const [name, binding] of yield* exportsOf(files, path, from)) {
      if (!found.has(name)) {
        found.set(name, binding);
      }
    }
  }
  return found;
});

const importsOf = Effect.fnUntraced(function* (
  files: Files,
  path: Path.Path,
  file: string
) {
  const found = new Map<string, Binding>();
  for (const match of codeOf(files, file).matchAll(IMPORT)) {
    const specifier = match.groups?.from ?? "";
    if (!specifier.startsWith(".")) {
      continue;
    }
    const from = yield* target(files, path, specifier, file);
    for (const { local, exported } of specifiers(match.groups?.names ?? "")) {
      found.set(exported, { file: from, name: local });
    }
  }
  return found;
});

/** The offsets of the declarations of a name in a file. */
const declarationsOf = (
  files: Files,
  file: string,
  name: string
): readonly number[] => {
  const pattern = new RegExp(
    `^(?:export\\s+)?(?:declare\\s+)?(?:abstract\\s+)?(?:const|let|var|function|class|interface|type|enum|namespace)\\s+${name.replace(DOLLAR, "\\$")}\\b`,
    "gmu"
  );
  return [...codeOf(files, file).matchAll(pattern)].map((match) => match.index);
};

/** Follows a binding to the file that declares it. */
const declare = Effect.fnUntraced(function* (
  files: Files,
  path: Path.Path,
  start: Binding
) {
  let binding = start;
  for (let depth = 0; depth < 20; depth += 1) {
    if (binding.name.startsWith("export:")) {
      const exported = binding.name.slice("export:".length);
      const next = (yield* exportsOf(files, path, binding.file)).get(exported);
      if (next === undefined) {
        return yield* unresolved(
          `${binding.file} does not export ${exported}.`
        );
      }
      binding = next;
    } else if (declarationsOf(files, binding.file, binding.name).length > 0) {
      return binding;
    } else {
      const imported = (yield* importsOf(files, path, binding.file)).get(
        binding.name
      );
      if (imported === undefined) {
        return yield* unresolved(
          `${binding.name} is not declared in ${binding.file}.`
        );
      }
      binding = { file: imported.file, name: `export:${imported.name}` };
    }
  }
  return yield* unresolved(
    `${start.name} in ${start.file} re-exports in a loop.`
  );
});

/** The TSDoc right before an offset, when there is one. */
const docBefore = (text: string, offset: number): string | undefined => {
  const before = text.slice(0, offset).trimEnd();
  if (!before.endsWith("*/")) {
    return;
  }
  const start = before.lastIndexOf("/**");
  return start === -1 ? undefined : before.slice(start);
};

const examplesOf = (doc: string): readonly string[] =>
  [...doc.replace(LEADING_STAR, "").matchAll(EXAMPLE)].map(
    (match) => match.groups?.code ?? ""
  );

const readPackage = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(path.join(root, "package.json"));
  return yield* decodePackage(text);
});

/**
 * Every public export of the built package, with its TSDoc and examples.
 *
 * @example
 * ```ts
 * const missing = Effect.map(collectDocs(root), (items) => items.filter((item) => item.examples.length === 0));
 * ```
 */
export const collectDocs = Effect.fn("collectDocs")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const pkg = yield* readPackage(root);
  const dist = path.join(root, "dist");
  if (!(yield* fs.exists(dist))) {
    return yield* CheckDocsError.make({
      code: "docs.not_built",
      message: "dist is missing. Run bun run build first.",
    });
  }
  const names = yield* fs.readDirectory(dist, { recursive: true });
  const files = new Map<string, string>();
  for (const name of names.filter((entry) => entry.endsWith(".d.ts"))) {
    const file = path.join(dist, name);
    files.set(file, yield* fs.readFileString(file));
  }
  const items: DocItem[] = [];
  for (const [entry, value] of Object.entries(pkg.exports)) {
    const types = typeof value === "string" ? undefined : value.types;
    if (
      types === undefined ||
      !types.endsWith(".d.ts") ||
      entry === GENERATED_ENTRY
    ) {
      continue;
    }
    const file = path.join(root, types);
    if (!files.has(file)) {
      return yield* CheckDocsError.make({
        code: "docs.not_built",
        message: `${types} is missing. Run bun run build first.`,
      });
    }
    const exported = [...(yield* exportsOf(files, path, file))].sort(
      ([a], [b]) => a.localeCompare(b)
    );
    for (const [name, binding] of exported) {
      const declared = yield* declare(files, path, binding);
      const text = files.get(declared.file) ?? "";
      const docs = declarationsOf(files, declared.file, declared.name)
        .map((offset) => docBefore(text, offset))
        .filter((found): found is string => found !== undefined);
      const doc = docs.find((one) => examplesOf(one).length > 0) ?? docs[0];
      items.push({
        entry,
        name,
        file: path.relative(root, declared.file),
        doc,
        examples: doc === undefined ? [] : examplesOf(doc),
      });
    }
  }
  return items;
});

export const PRELUDE = `import type { Job, RunContext, RunId, StraitClient } from "@strait/ts";
import type { RunApiShape, RunContext as EffectRunContext } from "@strait/ts/effect";
import type { Recording } from "@strait/ts/node";
import type { LambdaEvent } from "@strait/ts/serve/lambda";
import type { LanguageModel } from "ai";

declare global {
  /** The run context of a job handler. */
  const ctx: RunContext;
  /** The run context of an Effect job handler. */
  const effectCtx: EffectRunContext;
  /** A client of the REST API. */
  const client: StraitClient;
  /** The run token of an attempt. */
  const runToken: string;
  /** A run. */
  const runId: RunId;
  /** A request Strait sent. */
  const request: Request;
  /** The signing secret of the endpoint. */
  const secret: string;
  /** A signed unix-seconds timestamp. */
  const timestamp: number;
  /** A recording of HTTP calls. */
  const recording: Recording;
  /** An event of AWS Lambda. */
  const event: LambdaEvent;
  /** The run API of an attempt. */
  const api: RunApiShape;
  /** A model of the AI SDK. */
  const model: LanguageModel;
}
export {};
`;

const JOBS = `import { Schema } from "effect";
import { defineError, defineJob } from "@strait/ts";

const Order = Schema.Struct({ orderId: Schema.String });
export const chargeOrder = defineJob({ slug: "charge-order", input: Order }, async () => ({ charged: true }));
export const reserveStock = defineJob({ slug: "reserve-stock", input: Order }, async () => ({ reserved: true }));
export const shipOrder = defineJob({ slug: "ship-order", input: Order }, async () => ({ shipped: true }));
export const sendEmail = defineJob(
  { slug: "send-email", input: Schema.Struct({ to: Schema.String }) },
  async (input) => ({ sent: input.to }),
);
export const InvalidEmail = defineError("invalid_email", { retry: false });
export const sendWelcomeEmail = defineJob(
  {
    slug: "send-welcome-email",
    input: Schema.Struct({ userId: Schema.String, email: Schema.String }),
    output: Schema.Struct({ sent: Schema.Boolean }),
    errors: [InvalidEmail],
  },
  async () => ({ sent: true }),
);
export const transcodeVideo = defineJob(
  { slug: "transcode-video", input: Schema.Struct({ videoId: Schema.String }) },
  async (input) => ({ videoId: input.videoId, done: true }),
);
export const summarize = defineJob(
  { slug: "summarize", input: Schema.Struct({ text: Schema.String }) },
  async (input) => ({ summary: input.text.slice(0, 80) }),
);
export const jobs = [chargeOrder, reserveStock, shipOrder, sendEmail];
`;

/** The sample workflows a guide may import from `./workflows` (or `../src/workflows`). */
const WORKFLOWS = `import { Schema } from "effect";
import { defineEvent, defineWorkflow } from "@strait/ts";

export const verified = defineEvent("user.{userId}.verified", Schema.Struct({ at: Schema.String }));
export const onboardUser = defineWorkflow({ slug: "onboard-user" }, async (input: { userId: string; email: string }, step) => {
  const { accountId } = await step.run("create-account", () => ({ accountId: \`acc_\${input.userId}\` }));
  await step.sleep("wait-a-day", "1d");
  const answer = await step.waitForEvent("verified", verified({ userId: input.userId }), { timeout: "3d" });
  if (answer === null) {
    await step.run("send-reminder", () => ({ sent: input.userId }));
    return { status: "reminded", accountId };
  }
  return { status: "verified", accountId };
});
export const checkout = defineWorkflow({ slug: "checkout" }, async (input: { orderId: string }, step) =>
  step.run("charge", () => ({ charged: input.orderId })),
);
`;

/** The app a guide may import from `./app`. */
const APP = `import { defineApp } from "@strait/ts";
import { sendEmail } from "./jobs";
import { checkout, onboardUser } from "./workflows";

export const app = defineApp({ jobs: [sendEmail], workflows: [onboardUser, checkout] });
export type App = typeof app;
`;

const MARKDOWN_BLOCK = /^```(?:ts|typescript)\n(?<code>[\s\S]*?)^```/gmu;

/**
 * The ` ```ts ` blocks of the guides an agent reads, as items to compile. ` ```ts fragment ` blocks are left out.
 *
 * @example
 * ```ts
 * const items = Effect.runPromise(markdownExamples(root).pipe(Effect.provide(BunServices.layer)));
 * ```
 */
export const markdownExamples = Effect.fn("markdownExamples")(function* (
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const docs = (yield* fs.readDirectory(path.join(root, "docs")))
    .filter((name) => name.endsWith(".md"))
    .map((name) => `docs/${name}`);
  const items: DocItem[] = [];
  for (const file of ["AGENTS.md", "README.md", ...docs.sort()]) {
    const text = yield* fs.readFileString(path.join(root, file));
    for (const match of text.matchAll(MARKDOWN_BLOCK)) {
      const line = text.slice(0, match.index).split("\n").length;
      items.push({
        entry: "(guide)",
        name: `${file}:${line}`,
        file,
        doc: undefined,
        examples: [match.groups?.code ?? ""],
      });
    }
  }
  return items;
});

/** One error of a compiled example. */
interface ExampleError {
  readonly item: DocItem;
  readonly message: string;
}

/**
 * Compiles every example with tsgo and gives the errors, each with the export whose example it is.
 *
 * @example
 * ```ts
 * const errors = Effect.flatMap(collectDocs(root), (items) => compileExamples(root, items));
 * ```
 */
export const compileExamples = Effect.fn("compileExamples")(function* (
  root: string,
  items: readonly DocItem[]
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const dir = path.join(root, "node_modules", ".cache", "strait-doc-examples");
  yield* fs.remove(dir, { recursive: true, force: true });
  yield* fs.makeDirectory(dir, { recursive: true });
  const pkg = yield* readPackage(root);
  const paths: Record<string, readonly string[]> = {};
  for (const [entry, value] of Object.entries(pkg.exports)) {
    const source = typeof value === "string" ? undefined : value.bun;
    if (source !== undefined) {
      paths[`@strait/ts${entry.slice(1)}`] = [path.join(root, source)];
    }
  }
  const byFile = new Map<string, DocItem>();
  const written = new Set<string>();
  for (const item of items) {
    for (const code of item.examples) {
      if (written.has(code)) {
        continue;
      }
      written.add(code);
      const file = `example-${byFile.size}.ts`;
      byFile.set(file, item);
      yield* fs.writeFileString(
        path.join(dir, file),
        code
          .replace(OWN_JOBS, 'from "./jobs"')
          .replace(OWN_WORKFLOWS, 'from "./workflows"')
          .replace(OWN_APP, 'from "./app"')
      );
    }
  }
  const tsconfig = yield* encodeJson({
    compilerOptions: {
      strict: true,
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
      noImplicitAny: true,
      module: "ESNext",
      moduleResolution: "Bundler",
      moduleDetection: "force",
      target: "ES2023",
      lib: ["es2023", "DOM", "DOM.Iterable"],
      types: ["bun", "node"],
      resolveJsonModule: true,
      skipLibCheck: true,
      noEmit: true,
      paths,
    },
    include: ["*.ts"],
  });
  yield* fs.writeFileString(path.join(dir, "tsconfig.json"), tsconfig);
  yield* fs.writeFileString(path.join(dir, "prelude.d.ts"), PRELUDE);
  yield* fs.writeFileString(path.join(dir, "jobs.ts"), JOBS);
  yield* fs.writeFileString(path.join(dir, "workflows.ts"), WORKFLOWS);
  yield* fs.writeFileString(path.join(dir, "app.ts"), APP);
  const output = yield* spawner
    .string(
      ChildProcess.make(
        path.join(root, "node_modules", ".bin", "tsc"),
        ["-p", path.join(dir, "tsconfig.json"), "--pretty", "false"],
        { cwd: root }
      ),
      { includeStderr: true }
    )
    .pipe(
      Effect.mapError((cause) =>
        CheckDocsError.make({
          code: "docs.compiler_failed",
          message: `tsc did not run: ${cause.message}. Run bun install.`,
        })
      )
    );
  const errors: ExampleError[] = [];
  for (const line of output.split("\n")) {
    const match = COMPILER_ERROR.exec(line);
    const file = match?.groups?.file;
    if (file === undefined) {
      continue;
    }
    errors.push({
      item: byFile.get(file) ?? {
        entry: "(support)",
        name: file,
        file,
        doc: undefined,
        examples: [],
      },
      message: `${match?.groups?.at}: ${match?.groups?.message}`,
    });
  }
  if (errors.length === 0 && output.includes("error")) {
    return yield* CheckDocsError.make({
      code: "docs.compiler_failed",
      message: `tsc failed outside the examples: ${output}`,
    });
  }
  return errors;
});

const main = Effect.gen(function* () {
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  const items = yield* collectDocs(root);
  if (process.argv.includes("--json")) {
    yield* Console.log(yield* encodeJson(items));
    return;
  }
  const missing = [
    ...new Set(
      items
        .filter((item) => !EXEMPT.has(item.name))
        .flatMap((item) => {
          if (item.doc === undefined) {
            return [`${item.entry} ${item.name}: no TSDoc (${item.file})`];
          }
          return item.examples.length === 0
            ? [`${item.entry} ${item.name}: no @example (${item.file})`]
            : [];
        })
    ),
  ];
  if (missing.length > 0) {
    return yield* CheckDocsError.make({
      code: "docs.missing",
      message: `${missing.length} public exports lack TSDoc or an example. Add a TSDoc comment with an @example to each:\n${missing.join("\n")}`,
    });
  }
  const guides = yield* markdownExamples(root);
  const errors = yield* compileExamples(root, [...items, ...guides]);
  if (errors.length > 0) {
    return yield* CheckDocsError.make({
      code: "docs.example_error",
      message: `${errors.length} errors in the examples. Fix each example so it compiles:\n${errors
        .map(
          ({ item, message }) =>
            `${item.entry} ${item.name} (${item.file}) ${message}`
        )
        .join("\n")}`,
    });
  }
  yield* Console.log(
    `Every one of ${items.length} public exports has TSDoc and an example, and every example compiles, with the ${guides.length} code blocks of the guides.`
  );
});

if (import.meta.main) {
  BunRuntime.runMain(main.pipe(Effect.provide(BunServices.layer)));
}
