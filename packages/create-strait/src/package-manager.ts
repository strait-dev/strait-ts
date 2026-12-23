/**
 * The package managers a project can be made with. The templates are written for npm and Node; this module says the
 * same commands for pnpm and Bun.
 */
export type PackageManager = "npm" | "pnpm" | "bun";

/** The one that ran the command, from the user agent it sets. Others, and a direct start with Node, count as npm. */
export const detectPackageManager = (
  userAgent: string | undefined,
  onBun: boolean
): PackageManager => {
  const name = userAgent?.split("/")[0];
  if (name === "pnpm" || name === "bun" || name === "npm") {
    return name;
  }
  return onBun && name === undefined ? "bun" : "npm";
};

/** How each one starts create-strait. npm keeps the options before a `--` for itself. */
export const createCommand: Readonly<Record<PackageManager, string>> = {
  npm: "npm create strait@latest my-app -- --template worker",
  pnpm: "pnpm create strait@latest my-app --template worker",
  bun: "bunx create-strait@latest my-app --template worker",
};

const NPX = /\bnpx\b/gu;
const RUN_WITH_ARGS = /\bnpm run (?<script>[\w:-]+) -- /gu;
const SHORT_RUN = /\bnpm (?<script>test|start)\b/gu;
const NPM = /\bnpm (?=run |install\b)/gu;

/**
 * The npm commands of a text as commands of `manager`. `bun test` is not the script of package.json, so a script is
 * always run with `run`.
 */
export const commandsFor = (text: string, manager: PackageManager): string =>
  manager === "npm"
    ? text
    : text
        .replace(NPX, manager === "pnpm" ? "pnpm exec" : "bunx")
        .replace(RUN_WITH_ARGS, `${manager} run $<script> `)
        .replace(SHORT_RUN, `${manager} run $<script>`)
        .replace(NPM, `${manager} `);

const NODE = /^node /u;

/** A script of a template for `manager`: who installs with Bun runs on Bun. */
export const scriptFor = (script: string, manager: PackageManager): string => {
  if (manager !== "bun") {
    return script;
  }
  return script === "node --test"
    ? "bun test"
    : script
        .replace(NODE, "bun ")
        .replace("--env-file-if-exists=", "--env-file=");
};
