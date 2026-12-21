/**
 * `create-strait`: bootstrap a new Strait project on `@strait/ts` 0.7. Each template ships an `AGENTS.md` for coding
 * agents.
 *
 * Usage:
 *   bunx create-strait                        # interactive
 *   bunx create-strait my-app                 # with explicit name
 *   bunx create-strait my-app --template=worker
 */
import {
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { cancel, intro, isCancel, outro, select, text } from "@clack/prompts";
import pc from "picocolors";

const TEMPLATES = [
  {
    value: "worker",
    label: "Worker",
    hint: "Long-lived worker on one gRPC stream, with one defineJob",
  },
  {
    value: "serve-vercel",
    label: "Serve · Vercel",
    hint: "Next.js App Router + /api/strait HTTPS push handler",
  },
  {
    value: "serve-cloudflare",
    label: "Serve · Cloudflare Workers",
    hint: "wrangler.toml + fetch handler",
  },
  {
    value: "serve-bun",
    label: "Serve · Bun.serve",
    hint: "Single-file Bun.serve app that routes POST /api/strait to serve()",
  },
  {
    value: "serve-hono",
    label: "Serve · Hono",
    hint: "Minimal Hono app that passes c.req.raw to serve()",
  },
] as const;

type TemplateName = (typeof TEMPLATES)[number]["value"];

type Args = {
  readonly projectName?: string;
  readonly template?: TemplateName;
};

const parseArgs = (argv: readonly string[]): Args => {
  const positional: string[] = [];
  let template: TemplateName | undefined;

  for (const arg of argv) {
    if (arg.startsWith("--template=")) {
      const value = arg.slice("--template=".length);
      if (TEMPLATES.some((t) => t.value === value)) {
        template = value as TemplateName;
      }
    } else if (!arg.startsWith("-")) {
      positional.push(arg);
    }
  }

  return { projectName: positional[0], template };
};

const NON_SLUG_CHARS = /[^a-z0-9-]+/gu;
const EDGE_DASHES = /^-+|-+$/gu;

const slugify = (input: string): string =>
  input
    .toLowerCase()
    .trim()
    .replace(NON_SLUG_CHARS, "-")
    .replace(EDGE_DASHES, "")
    .slice(0, 80);

const validateProjectName = (input: string | undefined): string | undefined => {
  const trimmed = (input ?? "").trim();
  if (trimmed.length === 0) {
    return "Project name is required.";
  }
  return slugify(trimmed).length === 0
    ? "Project name must contain alphanumerics."
    : undefined;
};

const copyTemplate = (templateDir: string, target: string): void => {
  cpSync(templateDir, target, {
    recursive: true,
    errorOnExist: false,
    force: false,
  });

  // Rename gitignore → .gitignore for any template that ships one (npm
  // strips dotfiles from packed tarballs; templates use a sentinel name).
  const gitignoreSrc = join(target, "gitignore");
  if (existsSync(gitignoreSrc)) {
    const buf = readFileSync(gitignoreSrc);
    writeFileSync(join(target, ".gitignore"), buf);
  }
};

const rewritePackageJson = (target: string, projectName: string): void => {
  const pkgPath = join(target, "package.json");
  if (!existsSync(pkgPath)) {
    return;
  }
  const json = JSON.parse(readFileSync(pkgPath, "utf-8")) as {
    name?: string;
  } & Record<string, unknown>;
  json.name = projectName;
  writeFileSync(pkgPath, `${JSON.stringify(json, null, 2)}\n`);
};

const findTemplatesRoot = (): string => {
  const here = dirname(fileURLToPath(import.meta.url));
  // After bundling: dist/index.js → ../templates
  // In dev (bun run src/index.ts): src/index.ts → ../templates
  for (const candidate of [
    resolve(here, "..", "templates"),
    resolve(here, "..", "..", "templates"),
  ]) {
    if (existsSync(candidate) && readdirSync(candidate).length > 0) {
      return candidate;
    }
  }
  throw new Error("Could not locate create-strait templates directory");
};

export type ScaffoldOptions = {
  readonly target: string;
  readonly template: TemplateName;
  readonly projectName: string;
};

export const scaffold = (opts: ScaffoldOptions): void => {
  if (existsSync(opts.target) && readdirSync(opts.target).length > 0) {
    throw new Error(`Target directory "${opts.target}" is not empty.`);
  }

  const root = findTemplatesRoot();
  const templateDir = join(root, opts.template);
  if (!existsSync(templateDir)) {
    throw new Error(`Template "${opts.template}" not found at ${templateDir}`);
  }

  copyTemplate(templateDir, opts.target);
  rewritePackageJson(opts.target, opts.projectName);
};

const main = async (): Promise<void> => {
  intro(pc.bold(pc.cyan("create-strait")));

  const args = parseArgs(process.argv.slice(2));

  let projectNameInput = args.projectName;
  if (projectNameInput) {
    const err = validateProjectName(projectNameInput);
    if (err) {
      cancel(err);
      process.exit(1);
    }
  } else {
    const answer = await text({
      message: "Project name",
      placeholder: "my-strait-app",
      validate: validateProjectName,
    });
    if (isCancel(answer)) {
      cancel("Cancelled.");
      process.exit(0);
    }
    projectNameInput = answer;
  }

  let template: TemplateName | undefined = args.template;
  if (!template) {
    const answer = await select({
      message: "Pick a template",
      options: TEMPLATES.map((t) => ({
        value: t.value,
        label: t.label,
        hint: t.hint,
      })),
    });
    if (isCancel(answer)) {
      cancel("Cancelled.");
      process.exit(0);
    }
    template = answer as TemplateName;
  }

  const projectName = slugify(projectNameInput);
  const target = resolve(process.cwd(), projectName);

  try {
    scaffold({ target, template, projectName });
  } catch (err) {
    cancel(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  outro(
    [
      pc.green("Project ready!"),
      "",
      `  cd ${projectName}`,
      "  bun install",
      "  bun run dev",
      "",
      "README.md says how to deploy; AGENTS.md is for coding agents.",
      "",
      `Docs: ${pc.cyan("https://docs.strait.dev")}`,
    ].join("\n")
  );
};

const isCliEntry = (): boolean => {
  // Bun: import.meta.main is true when this file was executed directly.
  // Node: compare import.meta.url to argv[1].
  const meta = import.meta as ImportMeta & { main?: boolean };
  if (typeof meta.main === "boolean") {
    return meta.main;
  }
  const [, argv1] = process.argv;
  if (!argv1) {
    return false;
  }
  try {
    return import.meta.url === new URL(argv1, "file:///").href;
  } catch {
    return false;
  }
};

if (isCliEntry()) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
