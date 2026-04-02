import { generatedOperations } from "../src/internal/contracts/_generated/contracts";
import {
  collectGeneratedOperationPairs,
  collectOpenApiPairs,
  diffContractPairs,
  fetchOpenApiSpec,
  formatContractPairDiff,
} from "./validate-contracts.shared";

const run = async (): Promise<void> => {
  const source = await fetchOpenApiSpec();
  const generatedPairs = collectGeneratedOperationPairs(generatedOperations);
  const openApiPairs = collectOpenApiPairs(source);
  const diff = diffContractPairs(generatedPairs, openApiPairs);

  if (diff.extraGenerated.length > 0 || diff.missingGenerated.length > 0) {
    throw new Error(formatContractPairDiff(diff));
  }

  console.log(
    `Contract validation passed for ${generatedPairs.length} generated operations.`
  );
};

run().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
