// One-off migration: re-applies the naming pipeline against the existing
// generated contracts and updates functionName/domainMethodName in place.
// Used when the live OpenAPI spec is unavailable but only the naming logic
// has changed.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { generatedOperations } from "../src/internal/contracts/_generated/contracts";
import type { Method } from "./_naming";
import { resolveAllNames } from "./_naming";

const scriptDir = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(scriptDir, "..");

const contractsPath = resolve(
  repoRoot,
  "src/internal/contracts/_generated/contracts.ts"
);
const operationsPath = resolve(
  repoRoot,
  "src/internal/types/_generated/operations.ts"
);

const namingInputs = generatedOperations.map((operation) => ({
  id: operation.id,
  tag: operation.tag,
  method: operation.method as Method,
  path: operation.path,
  pathParamNames: operation.pathParamNames,
}));

const resolved = resolveAllNames(namingInputs);

const renamed: { id: string; from: string; to: string; kind: string }[] = [];

const patchFile = (path: string): void => {
  let source = readFileSync(path, "utf-8");

  for (const operation of generatedOperations) {
    const next = resolved.get(operation.id);
    if (!next) {
      continue;
    }

    if (next.functionName !== operation.functionName) {
      const idLiteral = JSON.stringify(operation.id);
      const fromLiteral = `functionName: ${JSON.stringify(operation.functionName)}`;
      const toLiteral = `functionName: ${JSON.stringify(next.functionName)}`;
      // biome-ignore lint/style/useUnicodeRegex: built from a string
      const linePattern = new RegExp(
        `(${idLiteral}[^\\n]*?)${fromLiteral}`,
        "g"
      );
      let replacedThisOp = false;
      source = source.replace(linePattern, (_match, prefix: string) => {
        replacedThisOp = true;
        return `${prefix}${toLiteral}`;
      });
      if (replacedThisOp) {
        renamed.push({
          id: operation.id,
          from: operation.functionName,
          to: next.functionName,
          kind: "functionName",
        });
      }
    }

    if (next.domainMethodName !== operation.domainMethodName) {
      const idLiteral = JSON.stringify(operation.id);
      const fromLiteral = `domainMethodName: ${JSON.stringify(operation.domainMethodName)}`;
      const toLiteral = `domainMethodName: ${JSON.stringify(next.domainMethodName)}`;
      // biome-ignore lint/style/useUnicodeRegex: built from a string
      const linePattern = new RegExp(
        `(${idLiteral}[^\\n]*?)${fromLiteral}`,
        "g"
      );
      let replacedThisOp = false;
      source = source.replace(linePattern, (_match, prefix: string) => {
        replacedThisOp = true;
        return `${prefix}${toLiteral}`;
      });
      if (replacedThisOp) {
        renamed.push({
          id: operation.id,
          from: operation.domainMethodName,
          to: next.domainMethodName,
          kind: "domainMethodName",
        });
      }
    }
  }

  writeFileSync(path, source, "utf-8");
};

patchFile(contractsPath);
patchFile(operationsPath);

const grouped = new Map<string, { from: string; to: string }>();
for (const change of renamed) {
  const key = `${change.id}:${change.kind}`;
  grouped.set(key, { from: change.from, to: change.to });
}

console.log(`Migrated ${grouped.size} name references.`);
const summary = renamed.reduce<
  Map<string, { from: string; to: string; ops: string[] }>
>((acc, change) => {
  const key = `${change.kind}: ${change.from} -> ${change.to}`;
  const current = acc.get(key) ?? {
    from: change.from,
    to: change.to,
    ops: [],
  };
  if (!current.ops.includes(change.id)) {
    current.ops.push(change.id);
  }
  acc.set(key, current);
  return acc;
}, new Map());

for (const [key, value] of summary.entries()) {
  console.log(`  ${key}  (${value.ops.join(", ")})`);
}
