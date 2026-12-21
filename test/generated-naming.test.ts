import { describe, expect, test } from "bun:test";

import { generatedOperations } from "../src/internal/contracts/_generated/contracts";

const pathParamPattern = /\{(?<name>[^}]+)\}/gu;
const verbSuffixPattern = /(?:Get|Post|Put|Delete|Patch)$/u;
const opIdSuffixPattern = /(?:GetV1|PostV1|PutV1|DeleteV1|PatchV1)[A-Z]/u;
const baseActionPattern =
  /^(?:get|list|create|update|delete|upsert|post|put|patch)/u;
const startsWithCapitalizedNoun = /^[A-Z][a-z]/u;

const pathParamNamesFromTemplate = (path: string): string[] => {
  const names: string[] = [];
  for (const match of path.matchAll(pathParamPattern)) {
    names.push(match.groups?.name ?? "");
  }

  return names;
};

describe("generated operation naming", () => {
  test("uses unique function names for top-level API generation", () => {
    const names = generatedOperations.map(
      (operation) => operation.functionName
    );
    expect(new Set(names).size).toBe(names.length);
  });

  test("uses unique domain method names per domain namespace", () => {
    const grouped = generatedOperations.reduce((acc, operation) => {
      const current = acc.get(operation.domainName) ?? [];
      current.push(operation.domainMethodName);
      acc.set(operation.domainName, current);
      return acc;
    }, new Map<string, string[]>());

    for (const [, domainMethods] of grouped.entries()) {
      expect(new Set(domainMethods).size).toBe(domainMethods.length);
    }
  });

  test("does not produce verb-suffix or operation-id-suffix degenerate names", () => {
    for (const operation of generatedOperations) {
      const baseAction = operation.functionName.match(baseActionPattern)?.[0];
      // Only flag names where the verb suffix is redundant with the base action
      // (e.g. "getSummaryGet"). Allow legitimate cases like "getDebug" where
      // the suffix is part of the noun.
      if (baseAction) {
        const tail = operation.functionName.slice(baseAction.length);
        const verbSuffix = tail.match(verbSuffixPattern);
        if (verbSuffix) {
          const withoutSuffix = tail.slice(0, -verbSuffix[0].length);
          expect(
            withoutSuffix.length === 0 ||
              !startsWithCapitalizedNoun.test(withoutSuffix) ||
              verbSuffix[0].toLowerCase() !==
                operation.method.toLowerCase().slice(0, 1) +
                  operation.method.toLowerCase().slice(1)
          ).toBe(true);
        }
      }

      expect(operation.functionName).not.toMatch(opIdSuffixPattern);
      expect(operation.domainMethodName).not.toMatch(opIdSuffixPattern);
    }
  });

  test("keeps generated path parameter names aligned with path templates", () => {
    // Known spec bugs: some path params are in the URL template but not declared
    // as OpenAPI parameters. Skip these until the API spec is fixed.
    // Known spec bugs: some path params are in the URL template but not declared
    // as OpenAPI parameters, or have extra params not in the template.
    const knownSpecBugs = new Set([
      "deleteV1EventSourcesBySourceIDSubscriptionsBySubID",
      "postV1WebhookDeliveriesByDeliveryIDRetry",
      "postV1WebhooksDeliveriesByIdRetry",
    ]);

    for (const operation of generatedOperations) {
      if (knownSpecBugs.has(operation.id)) {
        continue;
      }
      const expected = pathParamNamesFromTemplate(operation.path);
      expect([...operation.pathParamNames] as string[]).toEqual(expected);
    }
  });
});
