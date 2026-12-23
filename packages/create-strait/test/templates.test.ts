/**
 * What the templates write, for each package manager, and that their code compiles against the SDK of this repository.
 * Their own tests run here too: `bun test` finds them in `templates/`. `bun run test:templates` installs each one from
 * the packed SDK and starts it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { semver, spawn } from "bun";
import type { PackageManager } from "../src/package-manager";
import { scaffold, TEMPLATES } from "../src/scaffold";

const PACKAGE = resolve(import.meta.dir, "..");
const REPOSITORY = resolve(PACKAGE, "../..");
const MANAGERS: readonly PackageManager[] = ["npm", "pnpm", "bun"];

let folder: string;
beforeAll(() => {
  // Inside the package, so that zod and the types resolve from its node_modules.
  folder = mkdtempSync(join(PACKAGE, ".check-"));
  for (const manager of MANAGERS) {
    for (const { name } of TEMPLATES) {
      const target = join(folder, manager, name);
      scaffold({ manager, name: "shop", target, template: name });
    }
  }
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

const filesOf = (path: string): string[] =>
  readdirSync(path, { recursive: true, encoding: "utf-8" })
    .map((file) => join(path, file))
    .filter((file) => statSync(file).isFile());

const manifestOf = (
  manager: PackageManager,
  template: string
): {
  dependencies: { "@strait/ts": string };
  scripts: Record<string, string>;
} =>
  JSON.parse(
    readFileSync(join(folder, manager, template, "package.json"), "utf-8")
  );

const FOREIGN: Readonly<Record<PackageManager, RegExp>> = {
  npm: /\b(?:pnpm|bunx|bun run|bun install)\b/u,
  pnpm: /\b(?:npm|npx|bunx|bun run|bun install)\b/u,
  bun: /\b(?:npm|npx|pnpm)\b/u,
};
const SCRIPT =
  /\b(?:npm|pnpm|bun) (?:run (?<run>[\w:-]+)|(?<short>test|start))/gu;

const GUIDE = /node_modules\/@strait\/ts\/(?<path>[\w/.-]+\.md)/gu;

describe("each template", () => {
  test("names only guides that the SDK has", () => {
    for (const { name } of TEMPLATES) {
      const readme = readFileSync(
        join(folder, "npm", name, "README.md"),
        "utf-8"
      );
      const agents = readFileSync(
        join(folder, "npm", name, "AGENTS.md"),
        "utf-8"
      );
      const guides = [...`${readme}${agents}`.matchAll(GUIDE)].map(
        ({ groups }) => groups?.path ?? ""
      );
      expect(guides.length).toBeGreaterThan(2);
      expect(
        guides.filter((guide) => !existsSync(join(REPOSITORY, guide)))
      ).toEqual([]);
    }
  });

  test.each([...MANAGERS])(
    "names only commands of %s, and only scripts it has",
    (manager) => {
      for (const { name } of TEMPLATES) {
        const root = join(folder, manager, name);
        const { scripts } = manifestOf(manager, name);
        for (const file of filesOf(root)) {
          const text = readFileSync(file, "utf-8");
          const where = `${name}/${relative(root, file)}`;
          if (!file.endsWith("pnpm-workspace.yaml")) {
            expect([where, FOREIGN[manager].exec(text)?.[0]]).toEqual([
              where,
              undefined,
            ]);
          }
          for (const { groups } of text.matchAll(SCRIPT)) {
            const script = groups?.run ?? groups?.short ?? "";
            expect([where, script, script in scripts]).toEqual([
              where,
              script,
              true,
            ]);
          }
        }
      }
    }
  );

  test("runs on Bun when Bun made it, and on Node otherwise", () => {
    expect(manifestOf("npm", "worker").scripts).toMatchObject({
      start: "node --env-file-if-exists=.env src/main.ts",
      test: "node --test",
    });
    expect(manifestOf("bun", "worker").scripts).toMatchObject({
      start: "bun --env-file=.env src/main.ts",
      test: "bun test",
    });
  });

  test("has the pnpm settings only for pnpm", () => {
    const has = (manager: PackageManager) =>
      existsSync(
        join(folder, manager, "serve-cloudflare", "pnpm-workspace.yaml")
      );
    expect(MANAGERS.filter(has)).toEqual(["pnpm"]);
  });

  test("asks for the @strait/ts of this repository", () => {
    const { version }: { version: string } = JSON.parse(
      readFileSync(join(REPOSITORY, "package.json"), "utf-8")
    );
    for (const { name } of TEMPLATES) {
      const range = manifestOf("npm", name).dependencies["@strait/ts"];
      // Before the release the repository still has the version before it. A later version must fit the range.
      const unreleased = semver.order(version, range.slice(1)) < 0;
      expect([
        name,
        range,
        unreleased || semver.satisfies(version, range),
      ]).toEqual([name, range, true]);
    }
  });
});

test("the code of each template compiles against the SDK of this repository", async () => {
  // @hono/node-server is not a package of this repository: bun run test:templates compiles that file.
  const files = filesOf(join(folder, "npm")).filter(
    (file) => file.endsWith(".ts") && !file.endsWith("serve-hono/src/main.ts")
  );
  const source = (path: string) => [join(REPOSITORY, "src", path)];
  const config = join(folder, "tsconfig.json");
  const { compilerOptions } = JSON.parse(
    readFileSync(join(folder, "npm/worker/tsconfig.json"), "utf-8")
  );
  writeFileSync(
    config,
    JSON.stringify({
      compilerOptions: {
        ...compilerOptions,
        // The sources of the SDK are written for these two; a customer compiles its declarations.
        erasableSyntaxOnly: false,
        verbatimModuleSyntax: false,
        lib: ["ES2023", "DOM", "DOM.Iterable"],
        types: ["bun", "node"],
        paths: {
          "@strait/ts": source("index.ts"),
          "@strait/ts/serve": source("serve/index.ts"),
          "@strait/ts/serve/cloudflare": source("serve/cloudflare.ts"),
          "@strait/ts/testing": source("testing/index.ts"),
          "@strait/ts/worker": source("worker/index.ts"),
        },
      },
      files,
    })
  );
  const checked = spawn(
    [join(REPOSITORY, "node_modules/.bin/tsc"), "-p", config],
    { stdout: "pipe", stderr: "pipe" }
  );
  expect(await new Response(checked.stdout).text()).toBe("");
  expect(await checked.exited).toBe(0);
  expect(files.length).toBeGreaterThan(20);
}, 60_000);
