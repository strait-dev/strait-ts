import { defineConfig } from "tsdown";

const entry = {
  index: "src/index.ts",
  "effect/index": "src/effect/index.ts",
  "node/index": "src/node/index.ts",
  "ai/index": "src/ai/index.ts",
  otel: "src/otel.ts",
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
  // Imports of a package have no side effects: a declaration that tree-shaking drops takes its `import "effect"`
  // with it, so the Promise entries name no Effect module (SDK-117).
  treeshake: { moduleSideEffects: (_id, external) => !external },
});
