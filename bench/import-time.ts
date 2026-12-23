/**
 * How long `import "@strait/ts"` takes on Node, and how many files it loads. Each try is a new process, because a
 * process loads a module once. The time starts when Node has started.
 *
 * Run: `bun run build && bun run bench/import-time.ts [TRIES=7]`. It prints the median and the fastest try.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const TRIES = Number(process.argv[2] ?? 7);
const ROOT = resolve(import.meta.dir, "..");
const TARGETS = [
  "effect",
  "effect/Schema",
  "./dist/index.js",
  "./dist/serve/index.js",
  "./dist/testing/index.js",
  "./dist/worker/index.js",
  "./dist/effect/index.js",
];

const timed = (target: string) =>
  `const t = performance.now(); await import(${JSON.stringify(target)}); console.log(performance.now() - t);`;
const counted = (target: string) =>
  `import { registerHooks } from "node:module"; let n = 0; registerHooks({ load: (url, context, next) => { n++; return next(url, context); } }); await import(${JSON.stringify(target)}); console.log(n);`;

const node = (code: string): number => {
  const { status, stderr, stdout } = spawnSync(
    "node",
    ["--input-type=module", "-e", code],
    { cwd: ROOT, encoding: "utf8" }
  );
  if (status !== 0) {
    throw new Error(stderr);
  }
  return Number(stdout);
};

for (const target of TARGETS) {
  const times = Array.from({ length: TRIES }, () => node(timed(target))).sort(
    (a, b) => a - b
  );
  const median = times[Math.floor(TRIES / 2)] ?? 0;
  console.log(
    `${target.padEnd(26)} median ${median.toFixed(0).padStart(4)} ms   fastest ${(times[0] ?? 0).toFixed(0).padStart(4)} ms   ${node(counted(target))} files`
  );
}
