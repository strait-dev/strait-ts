/** The command as a person runs it: arguments, the project it writes, and its exit code. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CLI = resolve(import.meta.dir, "../src/index.ts");

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "create-strait-cli-"));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

const cli = (...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [CLI, ...args],
    { cwd, encoding: "utf-8" }
  );
  return { status, output: stdout + stderr };
};

describe("create-strait", () => {
  test("makes the project in a folder with the name as a slug, and says what to run next", () => {
    const { status, output } = cli("My Shop!", "--template=worker");
    expect(status).toBe(0);
    expect(output).toContain("cd my-shop");
    const pkg = JSON.parse(
      readFileSync(join(cwd, "my-shop", "package.json"), "utf-8")
    ) as { name: string };
    expect(pkg.name).toBe("my-shop");
    // npm strips dotfiles from a package: the template's file gets its dot here.
    expect(existsSync(join(cwd, "my-shop", ".gitignore"))).toBe(true);
  });

  test("a name with no letter or digit stops with exit code 1 and writes nothing", () => {
    const { status, output } = cli("!!!", "--template=worker");
    expect(status).toBe(1);
    expect(output).toContain("must contain alphanumerics");
    expect(readdirSync(cwd)).toEqual([]);
  });

  test("a folder that is not empty is left as it is", () => {
    mkdirSync(join(cwd, "shop"));
    writeFileSync(join(cwd, "shop", "mine.txt"), "keep");
    const { status, output } = cli("shop", "--template=serve-bun");
    expect(status).toBe(1);
    expect(output).toContain("is not empty");
    expect(readdirSync(join(cwd, "shop"))).toEqual(["mine.txt"]);
  });
});
