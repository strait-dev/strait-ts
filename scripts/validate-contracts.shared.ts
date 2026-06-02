import type { GeneratedOperation } from "../src/internal/contracts/_generated/contracts";

// Mirrors generate-contracts.ts: override with STRAIT_OPENAPI_URL to validate
// against a local/dev service. Note the prune set (Regions, CLI Auth, Admin
// DLQ/Outbox) is intentionally absent from the SDK, so validating against a
// raw dev spec reports those as "missing" by design.
export const OPENAPI_SPEC_URL =
  process.env.STRAIT_OPENAPI_URL ??
  "https://api.strait.dev/reference/openapi.json";

const supportedMethods = ["get", "post", "put", "patch", "delete"] as const;

type OpenApiDocument = {
  readonly paths?: Readonly<
    Record<string, Partial<Record<(typeof supportedMethods)[number], unknown>>>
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
      if (pathItem[method]) {
        pairs.push(`${method.toUpperCase()} ${path}`);
      }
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
  const response = await fetchImpl(OPENAPI_SPEC_URL);

  if (!response.ok) {
    throw new Error(
      `failed to fetch OpenAPI spec: ${response.status} ${response.statusText}`
    );
  }

  return await response.text();
};
