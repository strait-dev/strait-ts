/**
 * A project of `create-strait` as a new user has it: the packed `create-strait` started by a package manager, the
 * packed SDK of this checkout, and the commands of its README. npm runs on the oldest Node that is supported.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { file, sleep, spawn, which } from "bun";
import { packInto } from "../runtimes/matrix/app";
import { nodes } from "../runtimes/matrix/runtimes";

const CREATE_STRAIT = new URL("../../packages/create-strait", import.meta.url)
  .pathname;

export const MANAGERS = ["npm", "pnpm", "bun"] as const;
export type Manager = (typeof MANAGERS)[number];

export const isInstalled = (manager: Manager): boolean =>
  which(manager) !== null;

const [oldestNode] = nodes[0]?.command ?? [];

const OF_THESE_TESTS = /^(?:STRAIT_|npm_|NODE_ENV$|CI$|PORT$)/u;
const SDK_RANGE = /"@strait\/ts": "[^"]+"/u;

/** The shell of a new user: no variable of Strait, of CI or of a package manager that runs these tests. */
const environment = (
  manager: Manager,
  extra: Readonly<Record<string, string>>
) => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !OF_THESE_TESTS.test(name))
  ),
  ...(manager === "npm" && oldestNode !== undefined
    ? { PATH: `${dirname(oldestNode)}:${process.env.PATH}` }
    : {}),
  WRANGLER_SEND_METRICS: "false",
  NEXT_TELEMETRY_DISABLED: "1",
  ...extra,
});

const groups = new Set<number>();
const killGroup = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(-pid, signal);
  } catch {
    // Every process of the group ended.
  }
};
process.on("exit", () => {
  for (const pid of groups) {
    killGroup(pid, "SIGKILL");
  }
});

/** A command with all the processes it starts, and what they print. */
const start = (
  manager: Manager,
  command: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>> = {}
) => {
  const child = spawn([...command], {
    cwd,
    detached: true,
    env: environment(manager, env),
    stdout: "pipe",
    stderr: "pipe",
  });
  groups.add(child.pid);
  let text = "";
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      text += decoder.decode(chunk, { stream: true });
    }
  };
  const done = Promise.all([read(child.stdout), read(child.stderr)]);
  return {
    child,
    done,
    output: () => text,
    stop: async () => {
      killGroup(child.pid, "SIGTERM");
      const code = await Promise.race([child.exited, sleep(8000)]);
      killGroup(child.pid, "SIGKILL");
      groups.delete(child.pid);
      return code;
    },
  };
};

export type Running = ReturnType<typeof start>;

export interface Finished {
  readonly code: number;
  readonly output: string;
}

const finish = async (running: Running): Promise<Finished> => {
  const timer = setTimeout(
    () => killGroup(running.child.pid, "SIGKILL"),
    120_000
  );
  const code = await running.child.exited;
  await running.done;
  clearTimeout(timer);
  groups.delete(running.child.pid);
  return { code, output: running.output() };
};

/** A port that nothing listens on. */
export const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address !== null
          ? resolve(address.port)
          : reject(new Error("no port"))
      );
    });
  });

export interface Project {
  readonly folder: string;
  /** Runs a script of the project to its end. */
  readonly script: (
    name: string,
    env?: Readonly<Record<string, string>>
  ) => Promise<Finished>;
  /** Starts a script that goes on. */
  readonly start: (
    name: string,
    env?: Readonly<Record<string, string>>,
    args?: readonly string[]
  ) => Running;
}

/** The folder with both tarballs, and `create-strait` installed with each package manager. */
export const prepare = async (managers: readonly Manager[]) => {
  const root = mkdtempSync(join(tmpdir(), "strait-templates-"));
  const must = async (command: readonly string[], cwd: string) => {
    const { code, output } = await finish(start("bun", command, cwd));
    if (code !== 0) {
      throw new Error(`${command.join(" ")} exited ${code}\n${output}`);
    }
  };
  await Promise.all([
    packInto(root),
    must([process.execPath, "run", "build"], CREATE_STRAIT).then(() =>
      must(
        [
          process.execPath,
          "pm",
          "pack",
          "--ignore-scripts",
          "--filename",
          join(root, "create-strait.tgz"),
        ],
        CREATE_STRAIT
      )
    ),
  ]);
  await Promise.all(
    managers.map(async (manager) => {
      const folder = join(root, manager);
      mkdirSync(folder);
      writeFileSync(
        join(folder, "package.json"),
        JSON.stringify({
          private: true,
          dependencies: { "create-strait": "file:../create-strait.tgz" },
        })
      );
      await must([manager, "install"], folder);
    })
  );
  return { root, remove: () => rm(root, { recursive: true, force: true }) };
};

/** Makes a project with `create-strait` and gives it the packed SDK in place of the released one. */
export const makeProject = async (
  root: string,
  manager: Manager,
  template: string
): Promise<Project> => {
  const cwd = join(root, manager);
  const run = {
    npm: ["npm", "exec", "--", "create-strait"],
    pnpm: ["pnpm", "exec", "create-strait"],
    bun: ["bun", "x", "create-strait"],
  }[manager];
  const made = await finish(
    start(manager, [...run, template, "--template", template], cwd)
  );
  if (made.code !== 0 || !made.output.includes(`${manager} install`)) {
    throw new Error(`create-strait exited ${made.code}: ${made.output}`);
  }
  const folder = join(cwd, template);
  const path = join(folder, "package.json");
  const manifest = await file(path).text();
  writeFileSync(
    path,
    manifest.replace(
      SDK_RANGE,
      `"@strait/ts": "file:${join(root, "strait-ts.tgz")}"`
    )
  );
  const installed = await finish(start(manager, [manager, "install"], folder));
  if (installed.code !== 0) {
    throw new Error(`install exited ${installed.code}: ${installed.output}`);
  }
  return {
    folder,
    script: (name, env) =>
      finish(start(manager, [manager, "run", name], folder, env)),
    start: (name, env, args = []) =>
      start(
        manager,
        [
          manager,
          "run",
          name,
          ...(manager === "npm" && args.length > 0 ? ["--"] : []),
          ...args,
        ],
        folder,
        env
      ),
  };
};

/** Waits until a port takes connections, or the process ends. */
export const listening = async (
  running: Running,
  port: number
): Promise<void> => {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && running.child.exitCode === null) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: one try after the other
      await fetch(`http://localhost:${port}/`);
      return;
    } catch {
      await sleep(50);
    }
  }
  throw new Error(`Nothing listens on ${port}: ${running.output()}`);
};
