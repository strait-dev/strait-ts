import { defineConfig } from "tsdown";

const entry = {
  index: "src/index.ts",
  "node/index": "src/node/index.ts",
  "ai/index": "src/ai/index.ts",
  "admin/index": "src/admin/index.ts",
  otel: "src/otel.ts",
  "serve/index": "src/serve/index.ts",
  "serve/vercel": "src/serve/vercel.ts",
  "serve/cloudflare": "src/serve/cloudflare.ts",
  "serve/lambda": "src/serve/lambda.ts",
  "serve/netlify": "src/serve/netlify.ts",
  "serve/express": "src/serve/express.ts",
  "serve/hono": "src/serve/hono.ts",
  "serve/bun": "src/serve/bun.ts",
  "serve/sveltekit": "src/serve/sveltekit.ts",
  "serve/fastify": "src/serve/fastify.ts",
  "worker/index": "src/worker/index.ts",
  "worker/transport/index": "src/worker/transport/index.ts",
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
});
