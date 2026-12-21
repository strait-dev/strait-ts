import { defineConfig } from "tsdown";

/** The published build of `@strait/react`: one ESM entry with its declarations. Every package stays external. */
export default defineConfig({
  entry: { index: "src/index.ts" },
  format: "esm",
  outDir: "dist",
  target: "es2022",
  platform: "neutral",
  sourcemap: false,
  clean: true,
  dts: true,
  fixedExtension: false,
  tsconfig: "tsconfig.json",
  deps: { neverBundle: true },
});
