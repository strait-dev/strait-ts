/** The command: reads the arguments, asks a person for what is missing, writes the project and says what to run next. */
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import type { PackageManager } from "./package-manager";
import {
  commandsFor,
  createCommand,
  detectPackageManager,
} from "./package-manager";
import type { Prompts } from "./prompts";
import type { TemplateName } from "./scaffold";
import {
  isTemplate,
  neededNode,
  scaffold,
  TEMPLATES,
  version,
} from "./scaffold";

export interface Terminal {
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Whether a person can answer: stdin and stdout are a terminal. */
  readonly isTty: boolean;
  readonly print: (text: string) => void;
  readonly printError: (text: string) => void;
  readonly prompts: Prompts;
  readonly versions: { readonly node: string; readonly bun?: string };
}

/** Variables that CI and coding agents set. Some of them give a command a terminal, and nobody answers there. */
const UNATTENDED = [
  "CI",
  "AI_AGENT",
  "AGENT",
  "CLAUDECODE",
  "CODEX_SANDBOX",
  "CURSOR_AGENT",
  "GEMINI_CLI",
] as const;

const LIST = TEMPLATES.map(
  ({ name, label, hint }) => `  ${name.padEnd(18)}${label}: ${hint}`
).join("\n");

const help = (manager: PackageManager): string => `Makes a new Strait project.

Usage: create-strait [name] [--template <template>]

Options:
  -t, --template <template>  the template to start from
  -v, --version              print the version
  -h, --help                 print this text

Templates:
${LIST}

Example:
  ${createCommand[manager]}

Without a name or a template it asks, when there is a terminal.`;

const NOT_IN_A_NAME = /[^a-z0-9]+/gu;
const FIRST_DASH = /^-/u;
const LAST_DASH = /-$/u;

/** The name as a folder, an npm package and a Worker can have it. */
const slugify = (name: string): string =>
  name
    .toLowerCase()
    .replace(NOT_IN_A_NAME, "-")
    .replace(FIRST_DASH, "")
    .slice(0, 63)
    .replace(LAST_DASH, "");

const nameProblem = (name: string): string | undefined =>
  slugify(name) === ""
    ? "The name needs a letter from a to z or a digit."
    : undefined;

/** A mistake of the person who runs the command: its message is all they need. */
class UsageError extends Error {}

/**
 * The name and the template of the arguments. `npm create strait my-app --template worker` has no `--`, so npm takes
 * the option: it gives `worker` as a second name, or `--template=worker` in its variable.
 */
const readArgs = ({ args, env }: Terminal) => {
  const { positionals, values } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      template: { type: "string", short: "t" },
      version: { type: "boolean", short: "v" },
    },
  });
  const taken = env.npm_config_template;
  const names = [...positionals];
  let { template } = values;
  if (template === undefined && taken !== undefined) {
    template = taken === "true" ? names.pop() : taken;
  }
  return { ...values, names, template };
};

const checkTemplate = (template: string | undefined) => {
  if (template !== undefined && !isTemplate(template)) {
    throw new UsageError(
      `There is no template "${template}". The templates are:\n${LIST}`
    );
  }
  return template;
};

const isOlder = (current: string, needed: string): boolean => {
  const [major = 0, minor = 0] = current.split(".").map(Number);
  const [neededMajor = 0, neededMinor = 0] = needed.split(".").map(Number);
  return major < neededMajor || (major === neededMajor && minor < neededMinor);
};

/** What the machine may lack for this template. */
const missing = (
  template: TemplateName,
  manager: PackageManager,
  node: string
): string => {
  if (manager === "bun") {
    return "";
  }
  if (template === "serve-bun") {
    return "\nThis template runs on Bun. Install it first: https://bun.sh\n";
  }
  const needed = neededNode(template);
  return needed !== undefined && isOlder(node, needed)
    ? `\nThis project needs Node ${needed} or later, and this is Node ${node}. Update Node first.\n`
    : "";
};

const nextSteps = (template: TemplateName, folder: string): string => {
  const start = `  cd ${folder}\n  npm install\n  npm test`;
  return template === "worker"
    ? `${start}

To connect it to Strait, copy .env.example to .env and fill it in. Then:

  npm run register
  npm run dev`
    : `${start}
  npm run dev

Then call the job from a second terminal, in the same folder:

  npm run call`;
};

const create = async (terminal: Terminal): Promise<number> => {
  const { cwd, env, print, prompts, versions } = terminal;
  const manager = detectPackageManager(
    env.npm_config_user_agent,
    versions.bun !== undefined
  );
  const args = readArgs(terminal);
  if (args.help === true) {
    print(help(manager));
    return 0;
  }
  if (args.version === true) {
    print(version());
    return 0;
  }
  if (args.names.length > 1) {
    throw new UsageError(
      `One name, not ${args.names.length}: ${args.names.join(", ")}. Put a name with spaces in quotes.`
    );
  }
  const [given] = args.names;
  const problem = given === undefined ? undefined : nameProblem(given);
  if (problem !== undefined) {
    throw new UsageError(problem);
  }
  const chosen = checkTemplate(args.template);
  const attended =
    terminal.isTty && UNATTENDED.every((variable) => !env[variable]);
  if (!attended && (given === undefined || chosen === undefined)) {
    throw new UsageError(
      `Nobody can answer questions here, so give the name and the template:\n\n  ${createCommand[manager]}\n\nThe templates are:\n${LIST}`
    );
  }
  const answer = given ?? (await prompts.name(nameProblem));
  const template =
    answer === undefined ? undefined : (chosen ?? (await prompts.template()));
  if (answer === undefined || template === undefined) {
    print("Canceled. Nothing was written.");
    return 1;
  }
  const name = slugify(answer);
  scaffold({ manager, name, target: resolve(cwd, name), template });
  print(`
Made ${name} from the template ${template}.
${missing(template, manager, versions.node)}
Next:

${commandsFor(nextSteps(template, name), manager)}

README.md says how to deploy. AGENTS.md is for coding agents.`);
  return 0;
};

const isUsage = (error: unknown): boolean =>
  error instanceof UsageError ||
  (error instanceof TypeError &&
    "code" in error &&
    String(error.code).startsWith("ERR_PARSE_ARGS"));

/** Runs the command and gives its exit code. */
export const main = async (terminal: Terminal): Promise<number> => {
  try {
    return await create(terminal);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    terminal.printError(
      isUsage(error) ? `${message}\n\nAll options: --help` : message
    );
    return 1;
  }
};
