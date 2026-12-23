/** Writes a project from a template. It only adds files: nothing that is there is changed. */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PackageManager } from "./package-manager";
import { commandsFor, scriptFor } from "./package-manager";

export const TEMPLATES = [
  {
    name: "worker",
    label: "Worker",
    hint: "a long-lived process, no public URL",
  },
  {
    name: "serve-hono",
    label: "Hono",
    hint: "an HTTP handler on Node or Bun",
  },
  { name: "serve-bun", label: "Bun.serve", hint: "an HTTP handler on Bun" },
  {
    name: "serve-vercel",
    label: "Vercel",
    hint: "a Next.js App Router app",
  },
  {
    name: "serve-cloudflare",
    label: "Cloudflare Workers",
    hint: "a Worker with Wrangler",
  },
] as const;

export type TemplateName = (typeof TEMPLATES)[number]["name"];

export const isTemplate = (name: string | undefined): name is TemplateName =>
  TEMPLATES.some((template) => template.name === name);

/** The folder of this package, from `src/` and from the built `dist/`. */
const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The version of create-strait. */
export const version = (): string => {
  const manifest: { version: string } = JSON.parse(
    readFileSync(join(PACKAGE, "package.json"), "utf-8")
  );
  return manifest.version;
};

interface Manifest {
  engines?: { node?: string };
  name: string;
  scripts: Record<string, string>;
}

const readManifest = (template: TemplateName): Manifest =>
  JSON.parse(
    readFileSync(join(PACKAGE, "templates", template, "package.json"), "utf-8")
  );

/** The oldest Node a template runs on, or `undefined` when it needs none. */
export const neededNode = (template: TemplateName): string | undefined =>
  readManifest(template).engines?.node?.replace(">=", "");

const WRANGLER_NAME = /^name = .*$/mu;

export interface Project {
  readonly manager: PackageManager;
  readonly name: string;
  readonly target: string;
  readonly template: TemplateName;
}

const contentOf = (file: string, source: string, project: Project): string => {
  const { manager, name, template } = project;
  if (file === "package.json") {
    const manifest = readManifest(template);
    const scripts = Object.fromEntries(
      Object.entries(manifest.scripts).map(([key, script]) => [
        key,
        scriptFor(script, manager),
      ])
    );
    return `${JSON.stringify({ ...manifest, name, scripts }, null, 2)}\n`;
  }
  const text = commandsFor(readFileSync(source, "utf-8"), manager);
  return file === "wrangler.toml"
    ? text.replace(WRANGLER_NAME, `name = "${name}"`)
    : text;
};

/** Why nothing can be written to a folder, or `undefined` when it is new or empty. */
const occupied = (target: string): string | undefined => {
  if (!existsSync(target)) {
    return;
  }
  if (!statSync(target).isDirectory()) {
    return `${target} is a file. Give the project another name.`;
  }
  return readdirSync(target).length > 0
    ? `The folder ${target} is not empty. Give the project another name, or empty the folder.`
    : undefined;
};

/** Writes the project, or throws when its folder has something in it. */
export const scaffold = (project: Project): void => {
  const { manager, target, template } = project;
  const problem = occupied(target);
  if (problem !== undefined) {
    throw new Error(problem);
  }
  const root = join(PACKAGE, "templates", template);
  const files = readdirSync(root, { recursive: true, encoding: "utf-8" })
    .filter((file) => statSync(join(root, file)).isFile())
    .filter((file) => file !== "pnpm-workspace.yaml" || manager === "pnpm");
  for (const file of files) {
    // npm leaves a .gitignore out of a package, so the template has it without the dot.
    const path = join(target, file === "gitignore" ? ".gitignore" : file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contentOf(file, join(root, file), project), {
      flag: "wx",
    });
  }
};
