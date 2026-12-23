/**
 * The arguments of `run.ts`, read before anything starts. This module has no side effects, so a test can import it;
 * `run.ts` itself starts agents that cost money.
 */

/** What a call of `run.ts` asks for. */
export type Asked =
  | { readonly kind: "help"; readonly text: string }
  | { readonly kind: "refused"; readonly text: string }
  | {
      readonly keep: boolean;
      readonly kind: "run";
      readonly model: string;
      readonly reference: boolean;
      readonly rounds: number;
      readonly tarball: string | undefined;
      readonly tasks: readonly string[];
    };

const WITH_VALUE = ["--rounds", "--model", "--tarball"] as const;
const ALONE = ["--help", "-h", "--yes", "--keep", "--reference"] as const;
const WHOLE = /^[1-9]\d*$/u;
const DEFAULT_ROUNDS = 3;
const MAX_ROUNDS = 10;

const isOneOf = <T extends string>(
  list: readonly T[],
  text: string
): text is T => (list as readonly string[]).includes(text);

/** The text of `--help`. */
export const helpText = (tasks: readonly string[]): string =>
  `The agent gate: runs coding agents on the tasks of evals/agents/tasks. The agents cost money.

  bun evals/agents/run.ts [flags] [task ...]

Without a task, all of them run: ${tasks.join(", ")}

  --yes            starts the paid agents; without it nothing starts
  --reference      copies the reference answers in place of the agents, at no cost; needs no --yes
  --rounds <n>     how many rounds, 1 to ${MAX_ROUNDS} (default ${DEFAULT_ROUNDS})
  --model <name>   the model of the agents (default opus)
  --tarball <path> a package that is packed already; without it the repo is built and packed
  --keep           keeps the project of a task that passed
  --help, -h       prints this text and exits`;

/** Reads the arguments. `known` is the list of tasks that exist. */
export const readArgs = (
  args: readonly string[],
  known: readonly string[]
): Asked => {
  const refused = (what: string): Asked => ({
    kind: "refused",
    text: `${what}. Nothing was started. See --help`,
  });
  if (args.includes("--help") || args.includes("-h")) {
    return { kind: "help", text: helpText(known) };
  }
  const values = new Map<string, string>();
  const alone = new Set<string>();
  const tasks = new Set<string>();
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] ?? "";
    if (isOneOf(WITH_VALUE, arg)) {
      const value = args[at + 1];
      if (value === undefined || value === "" || value.startsWith("-")) {
        return refused(`${arg} needs a value`);
      }
      values.set(arg, value);
      at++;
    } else if (isOneOf(ALONE, arg)) {
      alone.add(arg);
    } else if (arg.startsWith("-")) {
      return refused(`There is no flag ${arg}`);
    } else if (known.includes(arg)) {
      tasks.add(arg);
    } else {
      return refused(`There is no task "${arg}". Tasks: ${known.join(", ")}`);
    }
  }
  const rounds = values.get("--rounds") ?? String(DEFAULT_ROUNDS);
  if (!WHOLE.test(rounds) || Number(rounds) > MAX_ROUNDS) {
    return refused(`--rounds is a whole number from 1 to ${MAX_ROUNDS}`);
  }
  const chosen =
    tasks.size === 0 ? known : known.filter((task) => tasks.has(task));
  const reference = alone.has("--reference");
  if (!(reference || alone.has("--yes"))) {
    return refused(
      `This starts ${chosen.length * Number(rounds)} paid agents. Add --yes to start them, or --reference to check the tasks at no cost`
    );
  }
  return {
    kind: "run",
    keep: alone.has("--keep"),
    model: values.get("--model") ?? "opus",
    reference,
    rounds: Number(rounds),
    tarball: values.get("--tarball"),
    tasks: chosen,
  };
};
