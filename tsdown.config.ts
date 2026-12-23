import { defineConfig } from "tsdown";

/**
 * A line at the top of the declarations of an entry that has the client. A function that returns an answer of the client
 * needs a name for its type under `declaration: true`. TypeScript finds one, `import("@strait/ts/api").Run`, only when
 * it has read that entry, and the bundler drops an import nobody uses.
 */
const NAMES_THE_API: Readonly<Record<string, string>> = {
  "index.d.ts": 'import type {} from "./api.js";',
  "effect/index.d.ts": 'import type {} from "../api.js";',
  "node/index.d.ts": 'import type {} from "../api.js";',
};

const entry = {
  index: "src/index.ts",
  api: "src/client/_generated/types.ts",
  "effect/index": "src/effect/index.ts",
  "node/index": "src/node/index.ts",
  "ai/index": "src/ai/index.ts",
  otel: "src/otel.ts",
  "browser-route/index": "src/browser-route/index.ts",
  "serve/index": "src/serve/index.ts",
  "serve/cloudflare": "src/serve/cloudflare.ts",
  "serve/lambda": "src/serve/lambda.ts",
  "serve/express": "src/serve/express.ts",
  "serve/next-pages": "src/serve/next-pages.ts",
  "serve/sveltekit": "src/serve/sveltekit.ts",
  "serve/fastify": "src/serve/fastify.ts",
  "worker/index": "src/worker/index.ts",
  "testing/index": "src/testing/index.ts",
};

export default defineConfig({
  entry,
  format: "esm",
  outDir: "dist",
  target: "node22",
  platform: "neutral",
  sourcemap: false,
  clean: true,
  dts: true,
  fixedExtension: false,
  tsconfig: "tsconfig.build.json",
  // Keep every package and node: built-in external; the package ships no
  // copies of its dependencies.
  deps: { neverBundle: true },
  banner: ({ fileName }) => ({ dts: NAMES_THE_API[fileName] ?? "" }),
  // Imports of a package have no side effects: a declaration that tree-shaking drops takes its `import "effect"`
  // with it, so the Promise entries name no Effect module (SDK-117).
  treeshake: { moduleSideEffects: (_id, external) => !external },
});
