/**
 * The golden values of a release: what the code version, the describe answer and the step keys are for a fixed set of
 * definitions. The recorder takes them from the published 0.7.2, the test from this repo.
 */
import { signedRequest } from "../serve/harness";

/** The version at the end of the `sdk` field. */
const VERSION = /@\d[^@]*$/u;
const SECRET = "whsec_golden_test_secret_of_32_characters";

/** The parts of an SDK the golden values need, with no type of a release. */
export interface GoldenSource {
  readonly definitions: Readonly<Record<string, object>>;
  readonly resolveCodeVersion: unknown;
  /** The option of `serve()` with the signing secret: `secret` in 0.7.2, `signingSecret` since 0.8.0. */
  readonly secretOption: "secret" | "signingSecret";
  readonly serve: unknown;
  readonly stepKeys: unknown;
  readonly testWorkflow: unknown;
}

export interface Golden {
  readonly code_versions: Readonly<Record<string, string>>;
  readonly describe: Readonly<Record<string, unknown>>;
  readonly step_keys: Readonly<Record<string, string>>;
}

const describeOf = async (
  { secretOption, serve }: GoldenSource,
  definitions: object
): Promise<unknown> => {
  const make = serve as (
    options: object
  ) => (request: Request) => Promise<Response>;
  const handler = make({
    ...definitions,
    [secretOption]: SECRET,
    // Only these variables: the host the tests run on must not name the code version or the URL.
    env: {},
    apiUrl: "https://api.example.com",
    url: "https://build-1.example.com/api/strait",
  });
  const response = await handler(
    await signedRequest({
      secret: SECRET,
      runId: "dsc_01JF8Z3V6Q7RX2K9M4N5P6Q7R8",
      body: '{"type":"describe"}',
      idempotencyKey: undefined,
      runToken: undefined,
      headers: { "x-strait-call": "describe" },
    })
  );
  if (response.status !== 200) {
    throw new Error(
      `describe answered ${response.status}: ${await response.text()}`
    );
  }
  const answer = (await response.json()) as Record<string, unknown>;
  // The one field that names the release.
  return { ...answer, sdk: String(answer.sdk).replace(VERSION, "") };
};

/** The golden values of one release. */
export const goldenOf = async (source: GoldenSource): Promise<Golden> => {
  const resolve = source.resolveCodeVersion as (
    options: object
  ) => Promise<string>;
  const drive = source.testWorkflow as (
    workflow: unknown,
    options: object
  ) => {
    readonly drive: () => Promise<{ readonly output?: unknown }>;
  };
  const code_versions: Record<string, string> = {};
  const describe: Record<string, unknown> = {};
  for (const [name, set] of Object.entries(source.definitions)) {
    // biome-ignore lint/performance/noAwaitInLoops: one set at a time, so a failure names it
    code_versions[name] = await resolve({ ...set, env: {} });
    describe[name] = await describeOf(source, set);
  }
  const { output } = await drive(source.stepKeys, {}).drive();
  return {
    code_versions,
    describe,
    step_keys: output as Record<string, string>,
  };
};
