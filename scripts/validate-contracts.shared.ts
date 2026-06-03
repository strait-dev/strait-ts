import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { GeneratedOperation } from "../src/internal/contracts/_generated/contracts";
import { PRUNED_TAGS } from "./pruned-tags";

// Mirrors generate-contracts.ts: override with STRAIT_OPENAPI_URL to validate
// against a local/dev service. Operations whose first tag is in PRUNED_TAGS
// are intentionally absent from the generated SDK and are skipped below so
// they are not reported as drift.
export const OPENAPI_SPEC_URL =
  process.env.STRAIT_OPENAPI_URL ??
  "https://api.strait.dev/reference/openapi.json";

// Committed offline snapshot used when STRAIT_OFFLINE_VALIDATE=1. Kept at the
// repo root (outside the published `schemas/` dir) so it is not packaged.
const SNAPSHOT_PATH = resolve(import.meta.dir, "../openapi-snapshot.json");

const supportedMethods = ["get", "post", "put", "patch", "delete"] as const;

type OpenApiOperation = { readonly tags?: readonly string[] };

type OpenApiDocument = {
  readonly paths?: Readonly<
    Record<
      string,
      Partial<Record<(typeof supportedMethods)[number], OpenApiOperation>>
    >
  >;
};

export type ContractPairDiff = {
  readonly extraGenerated: readonly string[];
  readonly missingGenerated: readonly string[];
};

export const collectGeneratedOperationPairs = (
  operations: readonly GeneratedOperation[]
): readonly string[] =>
  operations.map((operation) => `${operation.method} ${operation.path}`);

export const collectOpenApiPairs = (source: string): readonly string[] => {
  const spec = JSON.parse(source) as OpenApiDocument;
  const pairs: string[] = [];

  for (const [path, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const method of supportedMethods) {
      const operation = pathItem[method];
      if (!operation) {
        continue;
      }
      // Skip intentionally-pruned tags so they are not reported as drift.
      const tag = operation.tags?.[0];
      if (tag && PRUNED_TAGS.has(tag)) {
        continue;
      }
      pairs.push(`${method.toUpperCase()} ${path}`);
    }
  }

  return pairs;
};

export const diffContractPairs = (
  generatedPairs: readonly string[],
  openApiPairs: readonly string[]
): ContractPairDiff => {
  const generatedSet = new Set(generatedPairs);
  const openApiSet = new Set(openApiPairs);

  return {
    extraGenerated: generatedPairs
      .filter((pair) => !openApiSet.has(pair))
      .sort(),
    missingGenerated: openApiPairs
      .filter((pair) => !generatedSet.has(pair))
      .sort(),
  };
};

export const formatContractPairDiff = (diff: ContractPairDiff): string => {
  const sections: string[] = [];

  if (diff.missingGenerated.length > 0) {
    sections.push(
      [
        "Missing generated operations:",
        ...diff.missingGenerated.map((pair) => `  - ${pair}`),
      ].join("\n")
    );
  }

  if (diff.extraGenerated.length > 0) {
    sections.push(
      [
        "Extra generated operations:",
        ...diff.extraGenerated.map((pair) => `  - ${pair}`),
      ].join("\n")
    );
  }

  return sections.join("\n\n");
};

export const fetchOpenApiSpec = async (
  fetchImpl: typeof fetch = fetch
): Promise<string> => {
  // Deterministic, network-free validation against the committed snapshot.
  if (process.env.STRAIT_OFFLINE_VALIDATE === "1") {
    return readFileSync(SNAPSHOT_PATH, "utf8");
  }

  const response = await fetchImpl(OPENAPI_SPEC_URL);

  if (!response.ok) {
    throw new Error(
      `failed to fetch OpenAPI spec: ${response.status} ${response.statusText}`
    );
  }

  return await response.text();
};
