#!/usr/bin/env bun
/**
 * Vendors the upstream OpenAPI spec into `openapi-snapshot.json` (repo root,
 * outside the published `schemas/` dir) for deterministic, offline contract
 * validation (used by
 * `STRAIT_OFFLINE_VALIDATE=1 bun run validate:contracts`, e.g. in CI when the
 * live spec endpoint is unavailable).
 *
 * Source URL follows the same `STRAIT_OPENAPI_URL` override as the generator:
 *   bun run vendor:openapi
 *   STRAIT_OPENAPI_URL=http://localhost:8080/reference/openapi.json bun run vendor:openapi
 *
 * Re-run this whenever the contracts are regenerated so the snapshot tracks
 * the same spec the generated client was built from.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { OPENAPI_SPEC_URL } from "./validate-contracts.shared";

const outPath = resolve(import.meta.dir, "../openapi-snapshot.json");

console.log(`Fetching OpenAPI spec from ${OPENAPI_SPEC_URL}...`);
const response = await fetch(OPENAPI_SPEC_URL);
if (!response.ok) {
  console.error(
    `failed to fetch OpenAPI spec: ${response.status} ${response.statusText}`
  );
  process.exit(1);
}

const text = await response.text();
const parsed = JSON.parse(text) as unknown;
writeFileSync(outPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf-8");
console.log(`Wrote openapi-snapshot.json (${text.length} bytes)`);
