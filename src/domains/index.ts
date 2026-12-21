/**
 * Re-exports generated domain and operation bindings with named
 * convenience aliases for each API domain.
 *
 * @module
 */
import {
  domains as generatedDomains,
  operations as generatedOperations,
} from "./generated";

export type { OperationInput } from "./generated";

/** All generated operations grouped by API domain. */
export const domains = generatedDomains;

/** Flat map of all generated operations keyed by operation ID. */
export const operations = generatedOperations;

export const {
  health,
  sdk,
  analytics,
  apiKeys,
  audit,
  authentication,
  batchOperations,
  billing,
  canaryDeployments,
  deployments,
  environments,
  events,
  eventSources,
  jobGroups,
  jobs,
  logDrains,
  notifications,
  organizations,
  projects,
  rbac,
  runs,
  secrets,
  stats,
  webhooks,
  workflowPolicies,
  workflowRuns,
  workflows,
  workflowSteps,
} = domains;
// `export` is a reserved word; the Export domain is aliased as `dataExport`.
// It remains reachable as `domains.export` for bracket access.
export const dataExport = domains.export;

export const sdkRuns = sdk;
