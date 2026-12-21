/**
 * The version of the workflow protocol (`contracts/protocol/workflow/v1`) that `serve()` answers and registration
 * sends. Its own module with no import, so the Promise entry can read it.
 *
 * @module
 */

/** The protocol version `serve()` speaks. */
export const WORKFLOW_PROTOCOL = "1.0";
