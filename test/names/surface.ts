/**
 * Reads the names of the public interface from the types of the SDK: the arguments and the options of a function, and the
 * members of a type. It uses the checker of `typescript-oldest`, because the newest TypeScript has no API for programs.
 */
import { join } from "node:path";
import ts from "typescript-oldest";

const ROOT = join(import.meta.dir, "../..");

/** A public name, with the names of what it takes. */
export interface Name {
  /** The names of the arguments, for a function. */
  readonly arguments?: readonly string[];
  /** The names of the arguments of the handler it takes, for a function that takes one. */
  readonly handler?: readonly string[];
  /** The names in its last argument, `options`. */
  readonly options?: readonly string[];
}

const ENTRIES = {
  browserRoute: "src/browser-route/index.ts",
  domains: "src/client/_generated/domains.ts",
  root: "src/index.ts",
  serve: "src/serve/index.ts",
  testing: "src/testing/index.ts",
  worker: "src/worker/index.ts",
} as const;
export type Entry = keyof typeof ENTRIES;

const program = ts.createProgram(
  Object.values(ENTRIES).map((file) => join(ROOT, file)),
  {
    exactOptionalPropertyTypes: true,
    lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    resolveJsonModule: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2023,
    types: ["bun", "node"],
  }
);
const checker = program.getTypeChecker();

const has = (symbol: ts.Symbol, flag: ts.SymbolFlags): boolean =>
  // biome-ignore lint/suspicious/noBitwiseOperators: the flags of the compiler are bits
  (symbol.flags & flag) !== 0;

const exportsOf = (entry: Entry): ReadonlyMap<string, ts.Symbol> => {
  const file = program.getSourceFile(join(ROOT, ENTRIES[entry]));
  const module = file && checker.getSymbolAtLocation(file);
  if (module === undefined) {
    throw new Error(`${ENTRIES[entry]} has no exports`);
  }
  return new Map(
    checker
      .getExportsOfModule(module)
      .map((symbol) => [
        symbol.name,
        has(symbol, ts.SymbolFlags.Alias)
          ? checker.getAliasedSymbol(symbol)
          : symbol,
      ])
  );
};

/** The names of the properties of a type that a user writes: not the internal ones, which start with `~`. */
const propertiesOf = (given: ts.Type): readonly ts.Symbol[] => {
  // The options of a generic function are a condition on its definition: every branch of it counts.
  const type = checker.getNonNullableType(
    checker.getBaseConstraintOfType(given) ?? given
  );
  return type.isUnion()
    ? type.types.flatMap(propertiesOf)
    : checker
        .getPropertiesOfType(type)
        .filter(({ name }) => !(name.startsWith("~") || name.startsWith("__")));
};

const namesIn = (types: readonly ts.Type[]): readonly string[] =>
  [...new Set(types.flatMap(propertiesOf).map(({ name }) => name))].sort();

/** An argument that the code takes apart has no name in the types: only `options` are taken apart. */
const argumentName = ({ name }: ts.Symbol): string =>
  name.startsWith("__") ? "options" : name;

/** The names of the last arguments of a function that takes them as one tuple, whose type is a condition on the first. */
const labelsOf = (parameter: ts.Symbol): readonly string[] => {
  const given = checker.getTypeOfSymbol(parameter);
  const type = checker.getBaseConstraintOfType(given) ?? given;
  const labels = (type.isUnion() ? type.types : [type]).map((each) =>
    checker.isTupleType(each)
      ? (
          (each as ts.TypeReference).target as ts.TupleType
        ).labeledElementDeclarations?.flatMap((label) =>
          label === undefined ? [] : [label.name.getText()]
        )
      : undefined
  );
  return labels.reduce<readonly string[]>(
    (longest, each = []) => (each.length > longest.length ? each : longest),
    []
  );
};

/** The names of the arguments of a signature. */
const argumentNames = (parameter: ts.Symbol): readonly string[] => {
  const labels = parameter.name.startsWith("__") ? labelsOf(parameter) : [];
  return labels.length > 0 ? labels : [argumentName(parameter)];
};

/** Whether an argument takes anything: `options` of type `undefined` are there for another use of the same type. */
const isTaken = (parameter: ts.Symbol): boolean =>
  argumentName(parameter) !== "options" ||
  checker.getNonNullableType(checker.getTypeOfSymbol(parameter)).flags !==
    ts.TypeFlags.Never;

/** The names of a value of this type. Overloads count as one function that takes all of it. */
const nameOf = (type: ts.Type, optionsType?: ts.Type): Name => {
  const signatures = checker.getNonNullableType(type).getCallSignatures();
  if (signatures.length === 0) {
    return {};
  }
  const longest = signatures.reduce((a, b) =>
    b.parameters.length > a.parameters.length ? b : a
  );
  const given = signatures.flatMap(({ parameters }) => parameters);
  const typesOf = (wanted: string) =>
    given
      .filter((parameter) => argumentName(parameter) === wanted)
      .map((parameter) => checker.getTypeOfSymbol(parameter));
  const options = namesIn(
    optionsType === undefined ? typesOf("options") : [optionsType]
  );
  const [handler] = typesOf("handler").flatMap((each) =>
    each.getCallSignatures()
  );
  return {
    arguments: longest.parameters.filter(isTaken).flatMap(argumentNames),
    ...(options.length === 0 ? {} : { options }),
    ...(handler === undefined
      ? {}
      : { handler: handler.parameters.map(argumentName) }),
  };
};

/** The type that an entry exports under a name, or the type of a value that it exports. */
const typeOf = (entry: Entry, name: string): ts.Type => {
  const symbol = exportsOf(entry).get(name);
  if (symbol === undefined) {
    throw new Error(`${ENTRIES[entry]} exports no type ${name}`);
  }
  return has(symbol, ts.SymbolFlags.Type)
    ? checker.getDeclaredTypeOfSymbol(symbol)
    : checker.getTypeOfSymbol(symbol);
};

/**
 * The values that an entry exports, with what each takes. `optionTypes` names the exported type of the options where the
 * function has a conditional type there, which nobody can list the names of.
 */
export const valuesOf = (
  entry: Entry,
  optionTypes: Readonly<Record<string, string>> = {}
): ReadonlyMap<string, Name> =>
  new Map(
    [...exportsOf(entry)]
      .filter(
        ([, symbol]) =>
          has(symbol, ts.SymbolFlags.Value) &&
          !has(symbol, ts.SymbolFlags.Module)
      )
      .map(([name, symbol]) => {
        const options = optionTypes[name];
        return [
          name,
          nameOf(
            checker.getTypeOfSymbol(symbol),
            options === undefined ? undefined : typeOf(entry, options)
          ),
        ];
      })
  );

/** The members of an exported type or value, with what each takes. A path such as `RunContext.log` names the type of a member. */
export const membersOf = (
  entry: Entry,
  path: string
): ReadonlyMap<string, Name> => {
  const [first = "", ...rest] = path.split(".");
  let type = typeOf(entry, first);
  for (const name of rest) {
    const member = propertiesOf(type).find((each) => each.name === name);
    if (member === undefined) {
      throw new Error(`${path} has no member ${name}`);
    }
    type = checker.getTypeOfSymbol(member);
  }
  return new Map(
    propertiesOf(type).map((member) => [
      member.name,
      nameOf(checker.getTypeOfSymbol(member)),
    ])
  );
};
