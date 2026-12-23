/**
 * The projects of the agent gate: packs the SDK, makes a fresh project for a task, and grades what is in it. Nothing
 * here starts an agent, so `prove.ts` can use it at no cost.
 */
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const HERE = import.meta.dir;
const ROOT = resolve(HERE, "../..");
export const OUT = join(HERE, ".out");
export const TASKS: readonly string[] = (await readdir(join(HERE, "tasks"))).sort();

/** How a program ended, and what it printed. */
export interface Ran {
  readonly code: number;
  readonly out: string;
}

export const run = async (
  cmd: readonly string[],
  cwd: string,
  env: Record<string, string | undefined> = {}
): Promise<Ran> => {
  const proc = Bun.spawn([...cmd], {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code: await proc.exited, out: `${out}${err}` };
};

/** The tarball the projects install: the one given, or this repo, built and packed. */
export const pack = async (given: string | undefined): Promise<string> => {
  if (given !== undefined) {
    return resolve(given);
  }
  await mkdir(OUT, { recursive: true });
  const built = await run(["bun", "run", "build"], ROOT);
  if (built.code !== 0) {
    throw new Error(`bun run build failed:\n${built.out}`);
  }
  const packed = await run(["bun", "pm", "pack", "--destination", OUT, "--quiet"], ROOT);
  if (packed.code !== 0) {
    throw new Error(`bun pm pack failed:\n${packed.out}`);
  }
  const name = packed.out.match(/[\w.@-]+\.tgz/u)?.[0];
  if (name === undefined) {
    throw new Error(`bun pm pack named no tarball:\n${packed.out}`);
  }
  return resolve(OUT, name);
};

/** A fresh project of a task, installed, as the agent finds it. */
export const makeProject = async (task: string, tarball: string): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), `strait-eval-${task}-`));
  await cp(join(HERE, "start"), dir, { recursive: true });
  await cp(join(HERE, "tasks", task, "start"), dir, { recursive: true }).catch(() => undefined);
  const manifest = await readFile(join(dir, "package.json"), "utf8");
  await writeFile(join(dir, "package.json"), manifest.replace("__TARBALL__", tarball));
  const installed = await run(["bun", "install"], dir);
  if (installed.code !== 0) {
    throw new Error(`bun install failed in ${dir}:\n${installed.out}`);
  }
  await run(["git", "init", "-q"], dir);
  return dir;
};

/** Copies the reference answer of a task in, and adds the packages its `.deps` file lists, as an agent would. */
export const placeReference = async (task: string, dir: string): Promise<void> => {
  await cp(join(HERE, "tasks", task, "reference"), dir, { recursive: true });
  const deps = await readFile(join(dir, ".deps"), "utf8").catch(() => "");
  const names = deps.split(/\s+/u).filter((name) => name !== "");
  if (names.length > 0) {
    await rm(join(dir, ".deps"));
    const added = await run(["bun", "add", ...names], dir);
    if (added.code !== 0) {
      throw new Error(`bun add failed in ${dir}:\n${added.out}`);
    }
  }
};

/** Copies the hidden checks in and runs them, after the typecheck of the project. They come only now, so an agent cannot read or change them. */
export const grade = async (
  task: string,
  dir: string
): Promise<{ readonly typecheck: Ran; readonly tests: Ran }> => {
  const checks = join(dir, ".strait-eval");
  await rm(checks, { recursive: true, force: true });
  await cp(join(HERE, "tasks", task, "check"), checks, { recursive: true });
  await cp(join(HERE, "shared"), join(checks, "shared"), { recursive: true });
  const typecheck = await run(["bunx", "tsc", "--noEmit", "-p", "."], dir);
  const tests = await run(["bun", "test", "./.strait-eval"], dir, { STRAIT_TEST: "1" });
  return { typecheck, tests };
};
