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

export const health = domains.health;
export const sdk = domains.sdk;
export const analytics = domains.analytics;
export const apiKeys = domains.apiKeys;
export const audit = domains.audit;
export const authentication = domains.authentication;
export const batchOperations = domains.batchOperations;
export const billing = domains.billing;
export const canaryDeployments = domains.canaryDeployments;
export const deployments = domains.deployments;
export const environments = domains.environments;
export const events = domains.events;
export const eventSources = domains.eventSources;
// `export` is a reserved word; the Export domain is aliased as `dataExport`.
// It remains reachable as `domains.export` for bracket access.
export const dataExport = domains.export;
export const jobGroups = domains.jobGroups;
export const jobs = domains.jobs;
export const logDrains = domains.logDrains;
export const notifications = domains.notifications;
export const organizations = domains.organizations;
export const projects = domains.projects;
export const rbac = domains.rbac;
export const runs = domains.runs;
export const secrets = domains.secrets;
export const stats = domains.stats;
export const webhooks = domains.webhooks;
export const workflowPolicies = domains.workflowPolicies;
export const workflowRuns = domains.workflowRuns;
export const workflows = domains.workflows;
export const workflowSteps = domains.workflowSteps;

export const sdkRuns = sdk;
