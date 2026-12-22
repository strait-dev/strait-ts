/**
 * The cases of the type gates, written as comments in TypeScript that the compiler reads:
 *
 * - `//=> [id] value: Type` compares the type of a value with an exact type (T1). `any` equals only `any`.
 * - `//=> [id] type A is B` compares two types.
 * - `//! [id] TS2322` starts wrong code, and `//= twin` the correct code next to it (T2). The error must have that
 *   code and start right after the mark that a block comment with one `!` leaves.
 *
 * @module
 */

/**
 * One error of the compiler: where it starts, counted from 1, and what it says.
 *
 * @example
 * ```ts
 * const found: Diagnostic = { file: "a.ts", line: 1, column: 1, code: "TS2322", message: "Type ..." };
 * ```
 */
export interface Diagnostic {
  readonly code: string;
  readonly column: number;
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

/** An exact type of a value: it holds when its line compiles. */
interface ExactCase {
  readonly id: string;
  readonly kind: "exact";
  readonly line: number;
}

/** Wrong code and its twin: the lines of each, and the error the wrong code must give. */
interface MisuseCase {
  readonly code: string;
  readonly column: number;
  readonly id: string;
  readonly kind: "misuse";
  readonly line: number;
  readonly markLine: number;
  readonly twinEnd: number;
  readonly twinLine: number;
}

/**
 * A case of a file.
 *
 * @example
 * ```ts
 * const ids = parseCases("//=> [a] value: string").cases.map((one: TypeCase) => one.id);
 * ```
 */
export type TypeCase = ExactCase | MisuseCase;

/**
 * How a case ended: it holds, or why it does not. `accepted`: the wrong code compiles. `twin-refused`: the correct
 * code does not. `other-error`: the wrong code gives another error, or at another place. `not-exact`: the type is
 * another one.
 *
 * @example
 * ```ts
 * const verdict: Verdict = { id: "a", file: "a.ts", line: 3, state: "accepted", detail: "" };
 * ```
 */
export interface Verdict {
  readonly detail: string;
  readonly file: string;
  readonly id: string;
  readonly line: number;
  readonly state:
    | "holds"
    | "accepted"
    | "twin-refused"
    | "other-error"
    | "not-exact";
}

const EXACT =
  /^(?<indent>\s*)\/\/=> \[(?<id>[^\]]+)\] (?:type (?<raw>.+?) is|(?<value>[\w.$]+):) (?<type>.+)$/u;
const MISUSE = /^\s*\/\/! \[(?<id>[^\]]+)\] (?<code>TS\d+)$/u;
const TWIN = /^\s*\/\/= twin$/u;
const ANY_MARK = /^\s*\/\/(?:=>|!|=)/u;
const PLACE = "/*!*/";
/** What the compiler says of `true satisfies false`. */
const NOT_THE_SAME = "TS1360";

/**
 * The types the exact cases use, as an ambient file of the compiled project.
 *
 * @example
 * ```ts
 * yield* fs.writeFileString("exact.d.ts", EXACT_TYPES);
 * ```
 */
export const EXACT_TYPES = `/** Whether two types are the same to the compiler. \`any\` is only the same as \`any\`. */
type __Exact<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
/** One object type in place of an intersection, at every depth, so \`{ a } & { b }\` is \`{ a; b }\`. */
type __Flat<T> = 0 extends 1 & T ? "any" : T extends (...args: never[]) => unknown ? T : T extends object ? { [K in keyof T]: __Flat<T[K]> } : T;
type __Same<Value, Type> = __Exact<__Flat<Value>, __Flat<Type>>;
`;

const misuse = (
  lines: readonly string[],
  at: number,
  id: string,
  code: string
): MisuseCase => {
  const next = lines.findIndex(
    (line, index) => index > at && ANY_MARK.test(line)
  );
  if (next === -1 || !TWIN.test(lines[next] ?? "")) {
    throw new Error(`The misuse [${id}] has no "//= twin" after it.`);
  }
  const markIndex = lines.findIndex(
    (line, index) => index > at && index < next && line.includes(PLACE)
  );
  if (markIndex === -1) {
    throw new Error(`The misuse [${id}] has no ${PLACE} where its error is.`);
  }
  const after = lines.findIndex(
    (line, index) => index > next && (ANY_MARK.test(line) || line === "")
  );
  return {
    kind: "misuse",
    id,
    code,
    line: at + 1,
    markLine: markIndex + 1,
    column: (lines[markIndex] ?? "").indexOf(PLACE) + PLACE.length + 1,
    twinLine: next + 1,
    twinEnd: after === -1 ? lines.length : after,
  };
};

/**
 * The cases of a file, and the file as it is compiled: each exact case becomes a check on its own line, so every
 * line keeps its number.
 *
 * @example
 * ```ts
 * const { code, cases } = parseCases("const a = 1;\n//=> [one] a: 1");
 * ```
 */
export const parseCases = (
  source: string
): { readonly cases: readonly TypeCase[]; readonly code: string } => {
  const lines = source.split("\n");
  const cases: TypeCase[] = [];
  const code = lines.map((line, index) => {
    const wrong = MISUSE.exec(line)?.groups;
    if (wrong !== undefined) {
      cases.push(misuse(lines, index, wrong.id ?? "", wrong.code ?? ""));
      return line;
    }
    const exact = EXACT.exec(line)?.groups;
    if (exact === undefined) {
      if (ANY_MARK.test(line) && !TWIN.test(line)) {
        throw new Error(
          `Line ${index + 1} is not a case the gates can read: ${line}`
        );
      }
      return line;
    }
    const { id = "", indent = "", raw, type = "", value = "" } = exact;
    cases.push({ kind: "exact", id, line: index + 1 });
    // Only types, so the file still runs.
    return `${indent}true satisfies __Same<${raw ?? `typeof ${value}`}, ${type}>;`;
  });
  return { cases, code: code.join("\n") };
};

const said = (errors: readonly Diagnostic[]): string =>
  errors
    .map(
      ({ code, column, line, message }) =>
        `${line}:${column} ${code} ${message.split("\n")[0]}`
    )
    .join("; ");

const judgeMisuse = (
  one: MisuseCase,
  errors: readonly Diagnostic[]
): Pick<Verdict, "detail" | "state"> => {
  const twin = errors.filter(
    ({ line }) => line > one.twinLine && line <= one.twinEnd
  );
  if (twin.length > 0) {
    return { state: "twin-refused", detail: said(twin) };
  }
  const wrong = errors.filter(
    ({ line }) => line > one.line && line < one.twinLine
  );
  if (wrong.length === 0) {
    return { state: "accepted", detail: "the wrong code compiles" };
  }
  const [first] = wrong;
  return wrong.length === 1 &&
    first?.code === one.code &&
    first.line === one.markLine &&
    first.column === one.column
    ? { state: "holds", detail: "" }
    : {
        state: "other-error",
        detail: `expected ${one.markLine}:${one.column} ${one.code}, got ${said(wrong)}`,
      };
};

/**
 * How each case of a file ended, and the errors that belong to no case.
 *
 * @example
 * ```ts
 * const { verdicts, strays } = judge("a.ts", cases, diagnostics);
 * ```
 */
export const judge = (
  file: string,
  cases: readonly TypeCase[],
  diagnostics: readonly Diagnostic[]
): {
  readonly strays: readonly Diagnostic[];
  readonly verdicts: readonly Verdict[];
} => {
  const errors = diagnostics.filter((error) => error.file === file);
  const owns = (one: TypeCase, line: number) =>
    one.kind === "exact"
      ? line === one.line
      : line > one.line && line <= one.twinEnd;
  const verdicts = cases.map((one): Verdict => {
    const place = { id: one.id, file, line: one.line };
    if (one.kind === "misuse") {
      return { ...place, ...judgeMisuse(one, errors) };
    }
    const wrong = errors.filter(({ line }) => line === one.line);
    if (wrong.length === 0) {
      return { ...place, state: "holds", detail: "" };
    }
    // Any other error, such as a name that is not there, says nothing about the type.
    return wrong.every(({ code }) => code === NOT_THE_SAME)
      ? { ...place, state: "not-exact", detail: "the type is another one" }
      : { ...place, state: "other-error", detail: said(wrong) };
  });
  return {
    verdicts,
    strays: errors.filter(({ line }) => !cases.some((one) => owns(one, line))),
  };
};

const DIAGNOSTIC =
  /^(?<file>[^\s(][^(]*)\((?<line>\d+),(?<column>\d+)\): error (?<code>TS\d+): (?<message>.*)$/u;
const GLOBAL_ERROR = /^error (?<code>TS\d+): (?<message>.*)$/u;

/**
 * The errors in what `tsc --pretty false` prints. Lines with an indent belong to the message above them.
 *
 * @example
 * ```ts
 * const errors = readDiagnostics("a.ts(1,2): error TS2322: Type ...");
 * ```
 */
export const readDiagnostics = (output: string): readonly Diagnostic[] => {
  const found: Diagnostic[] = [];
  for (const line of output.split("\n")) {
    const groups = DIAGNOSTIC.exec(line)?.groups;
    const last = found.at(-1);
    if (groups !== undefined) {
      found.push({
        file: groups.file ?? "",
        line: Number(groups.line),
        column: Number(groups.column),
        code: groups.code ?? "",
        message: groups.message ?? "",
      });
    } else if (GLOBAL_ERROR.test(line)) {
      const { code = "", message = "" } = GLOBAL_ERROR.exec(line)?.groups ?? {};
      found.push({ file: "", line: 0, column: 0, code, message });
    } else if (line.startsWith("  ") && last !== undefined) {
      found[found.length - 1] = {
        ...last,
        message: `${last.message}\n${line}`,
      };
    }
  }
  return found;
};
