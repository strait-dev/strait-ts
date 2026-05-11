import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts" },
  format: ["esm"],
  target: "node20",
  platform: "node",
  dts: false,
  splitting: false,
  clean: true,
  sourcemap: false,
  shims: false,
  banner: { js: "#!/usr/bin/env node" },
});
