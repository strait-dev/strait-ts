/**
 * Tags intentionally excluded from the generated, customer-facing SDK.
 *
 * Shared between the contract generator (which strips these operations from
 * the spec before codegen) and the contract validator (which skips them when
 * diffing the generated surface against the live/snapshot spec, so the
 * intentional omissions are not reported as drift).
 *
 *  - Regions / CLI Auth / CLI: orchestration-only pivot (STR-509).
 *  - Admin DLQ / Admin Outbox: admin-only ops kept out of the public SDK.
 *  - Workers: served by the curated hand-written surface in
 *    `src/operations/workers.ts`, not the generated set.
 */
export const PRUNED_TAGS: ReadonlySet<string> = new Set([
  "Regions",
  "CLI Auth",
  "CLI",
  "Admin DLQ",
  "Admin Outbox",
  "Workers",
]);
