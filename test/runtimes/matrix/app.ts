/**
 * The app of the runtime matrix, installed as a customer installs it: `app/` in a new folder outside the repository,
 * with the tarball of the SDK and the packages of its hosts, and no path back to `src/`. `STRAIT_TS_TARBALL` tests a
 * tarball made elsewhere; without it the SDK is built and packed from this checkout.
 */
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { build, sleep, spawn } from "bun";

const ROOT = new URL("../../../", import.meta.url).pathname;
const APP = new URL("./app", import.meta.url).pathname;

/** Why the matrix does not run, or `undefined` when it does: it builds and installs packages, so it is asked for. */
export const matrixSkipped: string | undefined =
  process.env.STRAIT_TEST_MATRIX === "1" ||
  process.env.STRAIT_RUNTIMES_REQUIRED === "1"
    ? undefined
    : "set STRAIT_TEST_MATRIX=1 (bun run test:matrix)";

const run = async (command: readonly string[], cwd: string): Promise<void> => {
  const child = spawn([...command], { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(`${command.join(" ")} exited ${code}\n${stdout}${stderr}`);
  }
};

/** Puts the tarball of the SDK in a folder, as `strait-ts.tgz`. */
export const packInto = async (folder: string): Promise<void> => {
  const tarball = join(folder, "strait-ts.tgz");
  const given = process.env.STRAIT_TS_TARBALL;
  if (given !== undefined && given !== "") {
    cpSync(given, tarball);
    return;
  }
  await run([process.execPath, "x", "tsdown"], ROOT);
  await run([process.execPath, "pm", "pack", "--filename", tarball], ROOT);
};

/** The installed app. */
export interface MatrixApp {
  /** A certificate for `localhost` and its key, both PEM files. */
  readonly certificate: { readonly cert: string; readonly key: string };
  readonly folder: string;
  readonly remove: () => void;
}

/** Packs the SDK, installs the app in a new folder and makes a certificate for `localhost`. */
export const installApp = async (): Promise<MatrixApp> => {
  const folder = mkdtempSync(join(tmpdir(), "strait-matrix-"));
  const certificate = {
    cert: join(folder, "cert.pem"),
    key: join(folder, "key.pem"),
  };
  cpSync(APP, folder, { recursive: true });
  await packInto(folder);
  await Promise.all([
    run([process.execPath, "install", "--no-save"], folder),
    run(
      [
        "openssl",
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "2",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=DNS:localhost,IP:127.0.0.1",
        "-keyout",
        certificate.key,
        "-out",
        certificate.cert,
      ],
      folder
    ),
  ]);
  return {
    folder,
    certificate,
    remove: () => rmSync(folder, { recursive: true, force: true }),
  };
};

/** The files the installed SDK names in its `exports`, and the ones it does not ship. */
export const installedExports = (app: MatrixApp) => {
  const installed = join(app.folder, "node_modules/@strait/ts");
  const manifest = JSON.parse(
    readFileSync(join(installed, "package.json"), "utf8")
  ) as { readonly exports: Record<string, Record<string, string>> };
  const files = new Set(
    readdirSync(installed, { recursive: true }).map((file) => `./${file}`)
  );
  const targets = Object.values(manifest.exports).flatMap(Object.values);
  return { targets, missing: targets.filter((target) => !files.has(target)) };
};

/** Bundles a module of the app as a Workers module, for the browser target, and returns the path of the bundle. */
export const bundleWorker = async (
  app: MatrixApp,
  entry: string
): Promise<string> => {
  const result = await build({
    entrypoints: [join(app.folder, entry)],
    target: "browser",
    format: "esm",
    outdir: join(app.folder, "bundles"),
  });
  const [output] = result.outputs;
  if (output === undefined) {
    throw new AggregateError(result.logs, `${entry} built no output`);
  }
  return output.path;
};

/** A process of the app, with what it printed. */
export interface AppProcess {
  readonly child: Subprocess;
  readonly exited: Promise<number>;
  readonly output: () => string;
  /** Resolves with the text after `line` on the first line that starts with it. */
  readonly printed: (line: string, timeoutMs?: number) => Promise<string>;
}

const running = new Set<Subprocess>();
process.on("exit", () => {
  for (const child of running) {
    child.kill("SIGKILL");
  }
});

/** The environment of a production process: this one's, without the STRAIT_ variables of the developer. */
const environment = (extra: Readonly<Record<string, string>>) => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("STRAIT_"))
  ),
  NODE_ENV: "production",
  ...extra,
});

/** Starts a file of the app on a runtime. */
export const startProcess = (
  app: Pick<MatrixApp, "folder">,
  command: readonly string[],
  env: Readonly<Record<string, string>>
): AppProcess => {
  const child = spawn([...command], {
    cwd: app.folder,
    env: environment(env),
    stdout: "pipe",
    stderr: "pipe",
  });
  running.add(child);
  child.exited.then(() => running.delete(child));
  let text = "";
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      text += decoder.decode(chunk, { stream: true });
    }
  };
  read(child.stdout);
  read(child.stderr);
  const printed = async (line: string, timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = text
        .split("\n")
        .slice(0, -1)
        .find((each) => each.startsWith(line));
      if (found !== undefined) {
        return found.slice(line.length).trim();
      }
      if (child.exitCode !== null) {
        throw new Error(`exited ${child.exitCode} before "${line}": ${text}`);
      }
      // biome-ignore lint/performance/noAwaitInLoops: polling the output of the process
      await sleep(5);
    }
    throw new Error(`no "${line}" within ${timeoutMs} ms: ${text}`);
  };
  return { child, exited: child.exited, output: () => text, printed };
};

/** Fails with `message` when the values are not the same JSON. */
export const same = (actual: unknown, expected: unknown, what: string) => {
  const [a, b] = [actual, expected].map((value) =>
    String(JSON.stringify(value))
  ) as [string, string];
  if (a !== b) {
    throw new Error(`${what}: ${a.slice(0, 300)}, not ${b.slice(0, 300)}`);
  }
};

/** Runs `use` on each item, at most `limit` at a time, and keeps the order. */
export const eachAtMost = async <A, B>(
  limit: number,
  items: readonly A[],
  use: (item: A) => Promise<B>
): Promise<readonly B[]> => {
  const results: B[] = [];
  const queue = [...items.entries()];
  const take = async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const [index, item] = next;
      // biome-ignore lint/performance/noAwaitInLoops: each lane runs one item at a time
      results[index] = await use(item);
    }
  };
  await Promise.all(Array.from({ length: limit }, take));
  return results;
};
