/**
 * Fails when a public function or class of `@strait/ts` or `@strait/react` is used by no test.
 *
 *   bun run check:exports
 *
 * Every entry of the packages is loaded, and every file of the tests is parsed. An export counts as used when a test
 * calls it, constructs it, renders it, calls a method of it (`StraitError.make(...)`), compares with it
 * (`instanceof`, `toBeInstanceOf`), or asks for it as a service (`yield*`, `Context.get`, `provideService`). An import, a re-export or a mention in a type is no use.
 *
 * A test may know the function under another name or import it from the file that defines it, so what a name stands
 * for is read from the module it comes from and compared by identity, not by name.
 *
 * @module
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { resolveSync } from "bun";
import { Effect, Path, Schema } from "effect";
import { parseAst } from "rolldown/parseAst";
import { filesBelow, finish, GateError, readText } from "./gates";

const Exports = Schema.Struct({
  exports: Schema.Record(Schema.String, Schema.Struct({ bun: Schema.String })),
});
const decodeExports = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Exports)
);

/** The folders whose files the tests run. */
const TESTS = ["test", "packages/react/test"] as const;
/** The code under test: a module anywhere else is not loaded. */
const SOURCES = ["src/", "packages/react/src/"] as const;

/** Methods that use the class they are given: an assertion, and what reads or gives a service of Effect. */
const USE_ARGUMENTS: ReadonlySet<string> = new Set([
  "toBeInstanceOf",
  "get",
  "provideService",
]);

interface Node {
  readonly type: string;
  readonly [key: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string";

const childrenOf = (node: Node): readonly Node[] =>
  Object.values(node).flatMap((value) =>
    Array.isArray(value) ? value.filter(isNode) : [value].filter(isNode)
  );

const nameOf = (node: unknown): string | undefined => {
  if (!isNode(node)) {
    return;
  }
  if (node.type === "Identifier" || node.type === "JSXIdentifier") {
    return typeof node.name === "string" ? node.name : undefined;
  }
  return node.type === "Literal" && typeof node.value === "string"
    ? node.value
    : undefined;
};

/** `a` for `a`, `a.b` for `a.b`; `undefined` for anything else. */
const pathOf = (node: unknown): string | undefined => {
  if (!isNode(node)) {
    return;
  }
  if (node.type === "MemberExpression" && node.computed === false) {
    const [object, property] = [nameOf(node.object), nameOf(node.property)];
    return object === undefined || property === undefined
      ? undefined
      : `${object}.${property}`;
  }
  return node.type === "Literal" ? undefined : nameOf(node);
};

/** The names a node uses, as calls and comparisons do. */
const usedBy = (node: Node): readonly (string | undefined)[] => {
  switch (node.type) {
    case "CallExpression": {
      const callee = pathOf(node.callee);
      const method =
        isNode(node.callee) && node.callee.type === "MemberExpression"
          ? nameOf(node.callee.property)
          : undefined;
      const compared =
        method !== undefined &&
        USE_ARGUMENTS.has(method) &&
        Array.isArray(node.arguments)
          ? node.arguments.map(pathOf)
          : [];
      return [callee, ...compared];
    }
    case "NewExpression":
      return [pathOf(node.callee)];
    case "TaggedTemplateExpression":
      return [pathOf(node.tag)];
    case "JSXOpeningElement":
      return [pathOf(node.name)];
    case "YieldExpression":
      return [pathOf(node.argument)];
    case "BinaryExpression":
      return node.operator === "instanceof" ? [pathOf(node.right)] : [];
    default:
      return [];
  }
};

/**
 * One name a file got from another module. `imported` is `*` for the whole module.
 *
 * @example
 * ```ts
 * const binding: Binding = { local: "run", from: "../src/job/run", imported: "runJob" };
 * ```
 */
export interface Binding {
  readonly from: string;
  readonly imported: string;
  readonly local: string;
}

const staticImports = (node: Node): readonly Binding[] => {
  const from = nameOf(node.source);
  if (from === undefined || node.importKind === "type") {
    return [];
  }
  const specifiers = Array.isArray(node.specifiers)
    ? node.specifiers.filter(isNode)
    : [];
  return specifiers.map((each) => ({
    local: nameOf(each.local) ?? "",
    from,
    imported:
      each.type === "ImportNamespaceSpecifier"
        ? "*"
        : (nameOf(each.imported) ?? "default"),
  }));
};

/** `const { a: b } = await import("x")` and `const x = await import("x")`. */
const awaitedImports = (node: Node): readonly Binding[] => {
  const waited = node.init;
  const source =
    isNode(waited) &&
    waited.type === "AwaitExpression" &&
    isNode(waited.argument) &&
    waited.argument.type === "ImportExpression"
      ? nameOf(waited.argument.source)
      : undefined;
  if (source === undefined || !isNode(node.id)) {
    return [];
  }
  const whole = nameOf(node.id);
  if (whole !== undefined) {
    return [{ local: whole, from: source, imported: "*" }];
  }
  const properties = Array.isArray(node.id.properties)
    ? node.id.properties.filter(isNode)
    : [];
  return properties.map((each) => ({
    local: nameOf(each.value) ?? "",
    from: source,
    imported: nameOf(each.key) ?? "",
  }));
};

/**
 * The names a file imports, and the names it uses.
 *
 * @example
 * ```ts
 * const { bindings, used } = readUses("a.test.ts", source);
 * ```
 */
export const readUses = (
  file: string,
  source: string
): {
  readonly bindings: readonly Binding[];
  readonly used: ReadonlySet<string>;
} => {
  const bindings: Binding[] = [];
  const used = new Set<string>();
  const visit = (node: Node): void => {
    if (node.type === "ImportDeclaration") {
      bindings.push(...staticImports(node));
    } else if (node.type === "VariableDeclarator") {
      bindings.push(...awaitedImports(node));
    }
    for (const name of usedBy(node)) {
      if (name !== undefined) {
        used.add(name);
      }
    }
    for (const child of childrenOf(node)) {
      visit(child);
    }
  };
  const program: unknown = parseAst(
    source,
    { lang: file.endsWith("x") ? "tsx" : "ts" },
    file
  );
  if (isNode(program)) {
    visit(program);
  }
  return { bindings, used };
};

const load = Effect.fn("load")((file: string) =>
  Effect.tryPromise({
    try: (): Promise<Readonly<Record<string, unknown>>> => import(file),
    catch: (cause) =>
      GateError.make({
        code: "gate.unreadable",
        message: `${file} could not be loaded: ${String(cause)}`,
      }),
  })
);

/** What the used names of one file stand for. */
const valuesUsed = Effect.fn("valuesUsed")(function* (
  root: string,
  file: string
) {
  const path = yield* Path.Path;
  const { bindings, used } = readUses(file, yield* readText(file));
  const values: unknown[] = [];
  for (const { local, from, imported } of bindings) {
    const members = [...used].filter((name) => name.startsWith(`${local}.`));
    if (used.has(local) || members.length > 0) {
      const target = yield* Effect.try({
        try: () => resolveSync(from, path.dirname(file)),
        catch: () => undefined,
      }).pipe(Effect.orElseSucceed(() => ""));
      if (
        SOURCES.some((folder) => target.startsWith(path.join(root, folder)))
      ) {
        const module = yield* load(target);
        values.push(
          ...(imported === "*"
            ? members.map((name) => module[name.slice(local.length + 1)])
            : [module[imported]])
        );
      }
    }
  }
  return values;
});

const main = Effect.gen(function* () {
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  const pkg = yield* decodeExports(
    yield* readText(path.join(root, "package.json"))
  );
  const entries = [
    ...Object.entries(pkg.exports).map(
      ([entry, { bun }]) => [`@strait/ts${entry.slice(1)}`, bun] as const
    ),
    ["@strait/react", "packages/react/src/index.ts"] as const,
  ];
  const files = (yield* Effect.forEach(TESTS, (folder) =>
    filesBelow(
      path.join(root, folder),
      (file) =>
        (file.endsWith(".ts") || file.endsWith(".tsx")) &&
        !file.endsWith(".d.ts")
    )
  )).flat();
  const used = new Set(
    (yield* Effect.forEach(files, (file) => valuesUsed(root, file))).flat()
  );
  const problems: string[] = [];
  let checked = 0;
  for (const [entry, file] of entries) {
    const module = yield* load(path.join(root, file));
    for (const [name, value] of Object.entries(module)) {
      if (typeof value === "function") {
        checked += 1;
        if (!used.has(value)) {
          problems.push(`${name} of ${entry}`);
        }
      }
    }
  }
  yield* finish(
    "No test calls these exports. A mention in an import does not count",
    problems,
    `All ${checked} functions and classes of ${entries.length} entries are used by a test.`
  );
});

if (import.meta.main) {
  BunRuntime.runMain(main.pipe(Effect.provide(BunServices.layer)));
}
