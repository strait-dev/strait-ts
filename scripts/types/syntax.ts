/**
 * What the type gates read in the syntax of a file: `any` and `unknown` in the built declarations (T3), and casts in
 * the code that customers copy (T6). The parser is the one of rolldown, which the build already uses.
 *
 * @module
 */
import { parseSync } from "rolldown/utils";

/** A node of the syntax tree: a type, a place, and children under any name. */
interface SyntaxNode {
  readonly end: number;
  readonly start: number;
  readonly type: string;
  readonly [key: string]: unknown;
}

const isNode = (value: unknown): value is SyntaxNode =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string" &&
  "start" in value;

const childrenOf = (
  node: SyntaxNode
): ReadonlyArray<readonly [key: string, child: SyntaxNode]> =>
  Object.entries(node).flatMap(([key, value]) =>
    (Array.isArray(value) ? value : [value])
      .filter(isNode)
      .map((child) => [key, child] as const)
  );

const lineAt = (text: string, offset: number): number =>
  text.slice(0, offset).split("\n").length;

const nameOf = (value: unknown): string | undefined => {
  if (!isNode(value)) {
    return;
  }
  const name = value.name ?? value.value;
  return typeof name === "string" ? name : undefined;
};

/**
 * An `any` or `unknown` that a declaration file shows: the path of names that leads to it, such as
 * `RunContext.checkpoint.state`.
 *
 * @example
 * ```ts
 * const found: LooseType = { type: "unknown", path: "RunContext.checkpoint.state", line: 12 };
 * ```
 */
export interface LooseType {
  readonly line: number;
  readonly path: string;
  readonly type: "any" | "unknown";
}

const NAMED_NODES: ReadonlySet<string> = new Set([
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
  "ClassDeclaration",
  "VariableDeclarator",
  "TSDeclareFunction",
  "FunctionDeclaration",
  "TSModuleDeclaration",
  "Identifier",
  "TSPropertySignature",
  "TSMethodSignature",
  "PropertyDefinition",
  "TSAbstractPropertyDefinition",
  "MethodDefinition",
]);

/**
 * Every `any` and `unknown` of a declaration file. The two places where they only ask a question are left out: what
 * a conditional type compares with, and the limit of a type parameter. Nothing a user holds has those types.
 *
 * @example
 * ```ts
 * looseTypes("a.d.ts", "export interface A { readonly b: unknown }"); // [{ type: "unknown", path: "A.b", line: 1 }]
 * ```
 */
export const looseTypes = (
  file: string,
  text: string
): readonly LooseType[] => {
  const found: LooseType[] = [];
  const visit = (node: SyntaxNode, path: readonly string[]): void => {
    if (node.type === "TSAnyKeyword" || node.type === "TSUnknownKeyword") {
      found.push({
        type: node.type === "TSAnyKeyword" ? "any" : "unknown",
        path: path.join("."),
        line: lineAt(text, node.start),
      });
      return;
    }
    const name = NAMED_NODES.has(node.type)
      ? nameOf(node.id ?? node.key ?? node)
      : undefined;
    // A variable and the identifier in it are one name.
    const next =
      name === undefined || name === path.at(-1) ? path : [...path, name];
    for (const [key, child] of childrenOf(node)) {
      const asks =
        (node.type === "TSConditionalType" && key === "extendsType") ||
        (node.type === "TSTypeParameter" && key === "constraint");
      if (!asks) {
        visit(child, next);
      }
    }
  };
  const parsed = parseSync(file, text, { lang: "dts" });
  if (parsed.errors.length > 0) {
    throw new Error(`${file} does not parse: ${parsed.errors[0]?.message}`);
  }
  for (const statement of parsed.program.body) {
    if (isNode(statement)) {
      visit(statement, []);
    }
  }
  return found;
};

/**
 * A way around the types in a file: a cast, `any`, or a comment that turns the compiler off.
 *
 * @example
 * ```ts
 * const found: Escape = { line: 3, text: "req.body as Buffer" };
 * ```
 */
export interface Escape {
  readonly line: number;
  readonly text: string;
}

const SILENCE = /@ts-(?:ignore|expect-error|nocheck)/u;
const SPACES = /\s+/gu;

const isConst = (node: SyntaxNode): boolean =>
  isNode(node.typeAnnotation) &&
  nameOf(node.typeAnnotation.typeName) === "const";

const ESCAPE_IN_LINE = /\bas (?!const\b)[A-Za-z{(["]|[:<,|] ?any\b|@ts-/u;
const COMMENT_IN_LINE = /\/\*.*?\*\/|\/\/(?!.*@ts-).*$/gu;

const escapesByLine = (text: string): readonly Escape[] =>
  text.split("\n").flatMap((line, index) => {
    const code = line.replace(COMMENT_IN_LINE, "");
    return ESCAPE_IN_LINE.test(code)
      ? [{ line: index + 1, text: code.trim() }]
      : [];
  });

/**
 * The casts (but `as const`), the `any` and the `@ts-` comments of a file or of a code block of a guide. A fragment
 * of a guide may not parse; it is then read line by line.
 *
 * @example
 * ```ts
 * escapes("a.ts", "const a = b as string;"); // [{ line: 1, text: "b as string" }]
 * ```
 */
export const escapes = (
  file: string,
  text: string,
  fragment = false
): readonly Escape[] => {
  const found: Escape[] = [];
  const add = (node: { readonly end: number; readonly start: number }) =>
    found.push({
      line: lineAt(text, node.start),
      text: text.slice(node.start, node.end).replace(SPACES, " "),
    });
  const visit = (node: SyntaxNode): void => {
    const cast =
      node.type === "TSAsExpression" || node.type === "TSTypeAssertion";
    if ((cast && !isConst(node)) || node.type === "TSAnyKeyword") {
      add(node);
      return;
    }
    for (const [, child] of childrenOf(node)) {
      visit(child);
    }
  };
  const parsed = parseSync(file, text, {
    lang: file.endsWith(".tsx") ? "tsx" : "ts",
  });
  if (parsed.errors.length > 0 && fragment) {
    return escapesByLine(text);
  }
  if (parsed.errors.length > 0) {
    throw new Error(`${file} does not parse: ${parsed.errors[0]?.message}`);
  }
  for (const statement of parsed.program.body) {
    if (isNode(statement)) {
      visit(statement);
    }
  }
  for (const comment of parsed.comments) {
    if (SILENCE.test(comment.value)) {
      add(comment);
    }
  }
  return found;
};

const BLOCK =
  /^[ \t]*```(?<lang>ts|tsx|typescript)\b(?<info>[^\n]*)\n(?<code>[\s\S]*?)^[ \t]*```/gmu;

/** A TypeScript block of a guide: its code, the line it starts at, and whether its guide calls it a fragment. */
interface CodeBlock {
  readonly code: string;
  readonly extension: ".ts" | ".tsx";
  readonly fragment: boolean;
  readonly line: number;
}

/**
 * The TypeScript blocks of a guide in Markdown, each with the line it starts at.
 *
 * @example
 * ```ts
 * const blocks = codeBlocks("```ts\nconst a = 1;\n```");
 * ```
 */
export const codeBlocks = (markdown: string): readonly CodeBlock[] =>
  [...markdown.matchAll(BLOCK)].map((match) => ({
    code: match.groups?.code ?? "",
    extension: match.groups?.lang === "tsx" ? ".tsx" : ".ts",
    fragment: match.groups?.info?.includes("fragment") ?? false,
    line: lineAt(markdown, match.index) + 1,
  }));
