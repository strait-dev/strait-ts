/**
 * T8: what the compiler says of 18 common mistakes. The texts are saved, so a change to the types that makes one
 * worse shows in the diff, and a text that is too long to read fails.
 *
 * @module
 */
import { Effect, FileSystem, Path } from "effect";
import type { Diagnostic } from "./cases";
import type { Failure } from "./known";
import { CheckTypesError, compile } from "./workspace";

const FILE = "type-tests/messages/mistakes.ts";
const SAVED = "type-tests/messages/saved.md";
/** A text a person reads at once: about 6 lines of a terminal, and no type that is cut with `...`. */
const MAX_CHARACTERS = 480;
const MISTAKE = /^\/\/# (?<name>.+)$/u;
const TITLE = `# What the compiler says of common mistakes

Saved by \`bun run check:types --write\` from \`mistakes.ts\`. Do not edit by hand.
`;

/** A mistake of the file, with the lines of its code. */
interface Mistake {
  readonly code: string;
  readonly first: number;
  readonly last: number;
  readonly name: string;
}

const mistakesOf = (source: string): readonly Mistake[] => {
  const lines = source.split("\n");
  return lines.flatMap((line, index) => {
    const name = MISTAKE.exec(line)?.groups?.name;
    if (name === undefined) {
      return [];
    }
    const end = lines.findIndex((one, at) => at > index && one === "");
    return [
      {
        name,
        first: index + 2,
        last: end,
        code: lines.slice(index + 1, end).join("\n"),
      },
    ];
  });
};

const textOf = (errors: readonly Diagnostic[]): string =>
  errors.map(({ code, message }) => `${code}: ${message}`).join("\n");

/**
 * The mistakes whose text is too long, or that compile. A text that is not the saved one ends the check, unless
 * `write` saves it.
 *
 * @example
 * ```ts
 * const failures = yield* messageFailures(root, workspace, tsc, false);
 * ```
 */
export const messageFailures = Effect.fn("messageFailures")(function* (
  root: string,
  workspace: string,
  tsc: string,
  write: boolean
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = yield* fs.readFileString(path.join(root, FILE));
  const { diagnostics } = yield* compile(
    workspace,
    tsc,
    "tsconfig.messages.json"
  );
  const said = mistakesOf(source).map((mistake) => ({
    mistake,
    text: textOf(
      diagnostics.filter(
        ({ file, line }) =>
          file === FILE && line >= mistake.first && line <= mistake.last
      )
    ),
  }));
  const saved = `${TITLE}${said
    .map(
      ({ mistake, text }) =>
        `\n## ${mistake.name}\n\n\`\`\`ts\n${mistake.code}\n\`\`\`\n\n\`\`\`text\n${text}\n\`\`\`\n`
    )
    .join("")}`;
  if (write) {
    yield* fs.writeFileString(path.join(root, SAVED), saved);
  } else if (saved !== (yield* fs.readFileString(path.join(root, SAVED)))) {
    return yield* CheckTypesError.make({
      message: `The compiler says something else of a common mistake than ${SAVED}. Run bun run check:types --write and read the diff.`,
    });
  }
  return said.flatMap(({ mistake, text }): readonly Failure[] => {
    const place = `${FILE}:${mistake.first}`;
    const id = `message.${mistake.name.replaceAll(" ", "-")}`;
    if (text === "") {
      return [{ id, place, state: "accepted", detail: "the mistake compiles" }];
    }
    return text.length > MAX_CHARACTERS || text.includes("...")
      ? [
          {
            id,
            place,
            state: "long",
            detail: text.includes("...")
              ? 'the error cuts a type with "..."'
              : `the error has ${text.length} characters, and at most ${MAX_CHARACTERS} are quick to read`,
          },
        ]
      : [];
  });
});
