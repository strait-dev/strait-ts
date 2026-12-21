/**
 * The describe call of `serve()`. Strait (CLI `sync`) sends `POST <endpoint url>` with `X-Strait-Call: describe`, an
 * `X-Run-Id` of the form `dsc_<ulid>`, the body `{"type":"describe"}` and the usual signature over
 * `ts.run_id.body`. `serve()` checks it like any call and answers what this deploy runs: its code version, its
 * per-build URL, and its workflows and jobs in the shape of `POST /v2/workflows/register`.
 *
 * The shape of the answer lives here and only here ({@link describeAnswer}), so a change the server session asks for
 * is one change.
 *
 * @module
 */
import { Config, Effect, Option, Schema } from "effect";
import { version as SDK_VERSION } from "../../package.json";
import type {
  DefinitionsDocument,
  JobDefinitionEntry,
} from "../register/definitions";
import { HOST_URL_VARIABLES } from "../register/definitions";
import { WORKFLOW_PROTOCOL } from "./protocol-version";

/** The header that marks a describe call, and its value. */
export const DESCRIBE_HEADER = "x-strait-call";
export const DESCRIBE_VALUE = "describe";

/** The prefix of the run id of a describe call. */
export const DESCRIBE_RUN_PREFIX = "dsc_";

/** Whether a request is a describe call. */
export const isDescribeCall = (headers: Headers): boolean =>
  (headers.get(DESCRIBE_HEADER) ?? "").trim().toLowerCase() === DESCRIBE_VALUE;

/**
 * The body of a describe call, `{"type":"describe"}`. The signed run id must also start with `dsc_`, so a signed job
 * call sent again with the describe header is refused: the header is not signed, the run id is.
 */
export const decodeDescribeBody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ type: Schema.Literal(DESCRIBE_VALUE) }))
);

/** The answer of a describe call. */
export interface DescribeAnswer {
  readonly code_version: string;
  readonly jobs: readonly JobDefinitionEntry[];
  readonly protocol: string;
  readonly sdk: string;
  readonly url: string | null;
  readonly workflows: DefinitionsDocument["workflows"];
}

/** The answer of a describe call, from what `serve()` runs. */
export const describeAnswer = (input: {
  readonly codeVersion: string;
  readonly definitions: DefinitionsDocument;
  readonly url: string | null;
}): DescribeAnswer => ({
  protocol: WORKFLOW_PROTOCOL,
  sdk: `@strait/ts@${SDK_VERSION}`,
  code_version: input.codeVersion,
  url: input.url,
  workflows: input.definitions.workflows,
  jobs: input.definitions.jobs,
});

const SCHEME = /^https?:\/\//iu;

/**
 * The URL of this build as the host gives it (`VERCEL_URL`, `CF_PAGES_URL`, `DEPLOY_URL`, `RENDER_EXTERNAL_URL`, the
 * first that is set), as an origin; `None` when none is set. A host name without a scheme is read as `https://`.
 */
export const hostBuildOrigin = Effect.fn("strait.serve.hostBuildOrigin")(
  function* () {
    for (const name of HOST_URL_VARIABLES) {
      const value = Option.filter(
        Option.map(yield* Config.option(Config.String(name)), (text) =>
          text.trim()
        ),
        (text) => text !== ""
      );
      if (Option.isSome(value)) {
        const absolute = SCHEME.test(value.value)
          ? value.value
          : `https://${value.value}`;
        if (URL.canParse(absolute)) {
          return Option.some(new URL(absolute).origin);
        }
      }
    }
    return Option.none<string>();
  },
  Effect.orElseSucceed(() => Option.none<string>())
);

/**
 * The per-build URL of the answer: the `url` option as it is, else the host's build origin with the path of the
 * describe call (the route `serve()` is mounted on), else `null`.
 */
export const perBuildUrl = (
  given: string | undefined,
  hostOrigin: string | undefined,
  requestUrl: string
): string | null => {
  if (given !== undefined) {
    return given;
  }
  if (hostOrigin === undefined || !URL.canParse(requestUrl)) {
    return null;
  }
  return new URL(new URL(requestUrl).pathname, hostOrigin).toString();
};
