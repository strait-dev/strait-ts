import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { scaffold } from "../src/index";

const TEMPLATES = [
  "worker",
  "serve-vercel",
  "serve-cloudflare",
  "serve-bun",
  "serve-hono",
] as const;

/** The forms of the v1 SDK that 0.7.0 no longer has. */
const V1_FORMS = [
  "zodSchema",
  "executionMode",
  "projectId",
  "STRAIT_PROJECT_ID",
  "operationsPromise",
  "createConnectWorkerTransport",
  "slotsTotal",
] as const;

/** The repository root, whose `src` is the SDK the templates must compile against. */
const SDK_ROOT = resolve(import.meta.dir, "../../..");

const filesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (!statSync(path).isDirectory()) {
      return [path];
    }
    return name === "node_modules" ? [] : filesUnder(path);
  });

const NOT_EMPTY = /not empty/u;

describe("scaffold", () => {
  let workdir: string;

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), "create-strait-test-"));
  });

  afterEach(() => {
    rmSync(workdir, { recursive: true, force: true });
  });

  test("creates the worker template with its package name rewritten", () => {
    const target = join(workdir, "my-app");
    scaffold({ target, template: "worker", projectName: "my-app" });

    for (const file of [
      "package.json",
      "src/main.ts",
      "src/jobs.ts",
      "tsconfig.json",
      ".gitignore",
      "AGENTS.md",
    ]) {
      expect(existsSync(join(target, file))).toBe(true);
    }
    const pkg = JSON.parse(
      readFileSync(join(target, "package.json"), "utf-8")
    ) as { name: string; dependencies: Record<string, string> };
    expect(pkg.name).toBe("my-app");
  });

  test("every template depends on @strait/ts 0.7, has a README and an AGENTS.md, and uses no v1 form", () => {
    for (const template of TEMPLATES) {
      const target = join(workdir, template);
      scaffold({ target, template, projectName: `app-${template}` });
      const pkg = JSON.parse(
        readFileSync(join(target, "package.json"), "utf-8")
      ) as {
        dependencies: Record<string, string>;
        scripts: Record<string, string>;
      };
      expect(pkg.dependencies["@strait/ts"]).toBe("^0.7.0");
      expect(existsSync(join(target, "README.md"))).toBe(true);
      const agents = readFileSync(join(target, "AGENTS.md"), "utf-8");
      expect(agents).toContain("@strait/ts");
      expect(agents).toContain("defineJob");
      if (template !== "worker") {
        expect(pkg.scripts.register).toBe("bun run scripts/register.ts");
      }
      for (const file of filesUnder(target)) {
        const text = readFileSync(file, "utf-8");
        for (const form of V1_FORMS) {
          if (text.includes(form)) {
            throw new Error(
              `${template}/${relative(target, file)} still uses ${form}`
            );
          }
        }
      }
    }
  });

  test("the worker template tells people to set STRAIT_CODE_VERSION, or rely on the host commit", () => {
    const target = join(workdir, "worker");
    scaffold({ target, template: "worker", projectName: "worker" });
    for (const file of ["README.md", "AGENTS.md", "src/main.ts"]) {
      const text = readFileSync(join(target, file), "utf-8");
      expect(text).toContain("STRAIT_CODE_VERSION");
      expect(text).toContain("RENDER_GIT_COMMIT");
    }
  });

  test("rejects non-empty target directory", () => {
    const target = join(workdir, "occupied");
    scaffold({ target, template: "worker", projectName: "occupied" });

    expect(() =>
      scaffold({ target, template: "worker", projectName: "occupied" })
    ).toThrow(NOT_EMPTY);
  });
});

describe("the templates compile on @strait/ts 0.7", () => {
  let checkdir: string;

  beforeEach(() => {
    // Inside the repository, so zod, hono and the Bun types resolve from its node_modules.
    checkdir = mkdtempSync(join(SDK_ROOT, "packages/create-strait/.check-"));
  });

  afterEach(() => {
    rmSync(checkdir, { recursive: true, force: true });
  });

  // The templates install ^0.7.0, so they are checked with the last 0.7 from npm. When they move to the SDK of this
  // repository, `sdk` gives its sources again.
  test("the Strait code of every template typechecks against the SDK it installs", () => {
    const files: string[] = [];
    for (const template of TEMPLATES) {
      const target = join(checkdir, template);
      scaffold({ target, template, projectName: template });
      files.push(
        ...filesUnder(target).filter(
          (file) =>
            file.endsWith(".ts") &&
            (file.includes("/src/") ||
              file.includes("/scripts/") ||
              file.endsWith("route.ts"))
        )
      );
    }
    for (const template of TEMPLATES) {
      expect(
        JSON.parse(
          readFileSync(join(checkdir, template, "package.json"), "utf-8")
        ).dependencies["@strait/ts"]
      ).toBe("^0.7.0");
    }
    const sdk = (path: string) => [
      join(SDK_ROOT, "node_modules/strait-ts-0.7.2/dist", path),
    ];
    writeFileSync(
      join(checkdir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          lib: ["ES2022", "DOM"],
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          resolveJsonModule: true,
          types: ["bun"],
          paths: {
            "@strait/ts": sdk("index.d.ts"),
            "@strait/ts/node": sdk("node/index.d.ts"),
            "@strait/ts/serve": sdk("serve/index.d.ts"),
            "@strait/ts/serve/cloudflare": sdk("serve/cloudflare.d.ts"),
            "@strait/ts/worker": sdk("worker/index.d.ts"),
          },
        },
        files,
      })
    );
    const checked = spawnSync(
      join(SDK_ROOT, "node_modules/.bin/tsc"),
      ["-p", join(checkdir, "tsconfig.json")],
      { encoding: "utf-8" }
    );
    expect(`${checked.stdout}${checked.stderr}`).toBe("");
    expect(checked.status).toBe(0);
    expect(files.length).toBeGreaterThanOrEqual(13);
  }, 120_000);
});
