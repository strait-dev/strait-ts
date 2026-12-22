/**
 * Finds the runtimes of the matrix on this machine. Each Node version comes from `STRAIT_NODE_<major>`, else the newest
 * one in the folders of nvm, fnm and the GitHub tool cache, else the `node` on PATH. Deno comes from `STRAIT_DENO`, else
 * PATH, else `~/.deno`, when it is Deno 2 or newer.
 */
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { semver, spawnSync, which } from "bun";

/** A runtime of the matrix: how to run a file on it, or how to install it when it is not here. */
export interface Runtime {
  /** The command that runs a script, or `undefined` when the runtime is not installed. */
  readonly command: readonly string[] | undefined;
  readonly missing: string;
  readonly name: string;
}

/** The Node versions the SDK supports and tests. */
export const NODE_MAJORS = [22, 24, 26] as const;

const LEADING_V = /^v/u;

/** Folders with one folder for each Node version, and where the binary is in it. */
const nodeFolders = (): readonly (readonly [string, string])[] => {
  const { NVM_DIR, FNM_DIR, RUNNER_TOOL_CACHE } = process.env;
  const home = homedir();
  const fnm = "installation/bin/node";
  return [
    [join(NVM_DIR ?? join(home, ".nvm"), "versions/node"), "bin/node"],
    ...(FNM_DIR === undefined
      ? []
      : [[join(FNM_DIR, "node-versions"), fnm] as const]),
    [join(home, ".local/share/fnm/node-versions"), fnm],
    [join(home, "Library/Application Support/fnm/node-versions"), fnm],
    ...(RUNNER_TOOL_CACHE === undefined
      ? []
      : [
          [
            join(RUNNER_TOOL_CACHE, "node"),
            `${process.arch}/bin/node`,
          ] as const,
        ]),
  ];
};

const installedNodes = (): readonly {
  readonly version: string;
  readonly path: string;
}[] =>
  nodeFolders().flatMap(([folder, binary]) =>
    existsSync(folder)
      ? readdirSync(folder)
          .map((name) => ({
            version: name.replace(LEADING_V, ""),
            path: join(folder, name, binary),
          }))
          .filter(({ path }) => existsSync(path))
      : []
  );

const versionOf = (binary: string): string =>
  spawnSync([binary, "--version"]).stdout.toString().trim();

const findNode = (major: number): string | undefined => {
  const named = process.env[`STRAIT_NODE_${major}`];
  if (named !== undefined && named !== "") {
    return named;
  }
  const newest = installedNodes()
    .filter(({ version }) => version.startsWith(`${major}.`))
    .sort((a, b) => semver.order(b.version, a.version))
    .at(0);
  if (newest !== undefined) {
    return newest.path;
  }
  const onPath = which("node");
  return onPath !== null && versionOf(onPath).startsWith(`v${major}.`)
    ? onPath
    : undefined;
};

/** Node, one entry for each version of {@link NODE_MAJORS}. */
export const nodes: readonly Runtime[] = NODE_MAJORS.map((major) => {
  const path = findNode(major);
  if (path !== undefined && !versionOf(path).startsWith(`v${major}.`)) {
    throw new Error(
      `STRAIT_NODE_${major} is ${path}, which is not Node ${major}`
    );
  }
  return {
    name: `Node ${major}`,
    command: path === undefined ? undefined : [path],
    missing: `nvm install ${major}, or set STRAIT_NODE_${major} to a node binary`,
  };
});

/** The Bun that runs the tests. */
export const bun: Runtime = {
  name: "Bun",
  command: [process.execPath],
  missing: "",
};

const DENO_2 = /^deno (?:[2-9]|\d\d)/u;

const findDeno = (): string | undefined => {
  const found = [
    process.env.STRAIT_DENO,
    which("deno") ?? undefined,
    join(homedir(), ".deno/bin/deno"),
  ];
  return found.find(
    (path) =>
      path !== undefined && existsSync(path) && DENO_2.test(versionOf(path))
  );
};

/** The Deno binary, or `undefined` when there is none. */
export const denoPath = findDeno();

/** Deno 2 or newer. */
export const deno: Runtime = {
  name: "Deno",
  command:
    denoPath === undefined
      ? undefined
      : [denoPath, "run", "-A", "--no-prompt", "--node-modules-dir=manual"],
  missing:
    "install Deno 2 (curl -fsSL https://deno.land/install.sh | sh), or set STRAIT_DENO to its binary",
};
