/**
 * The list of names that every Strait SDK shares, `sdk-names.json`, against what this SDK exports: each word of the list,
 * its arguments and its options in camelCase, compared in both directions. An extra name fails, and so does a missing
 * one.
 *
 * The list knows nothing of TypeScript. What only this SDK has is in `ONLY_TYPESCRIPT` below, each with its reason. To
 * add a public name, add it to the list when another language needs it too, and here when not.
 */
import { describe, expect, test } from "bun:test";
import { SDK_ERROR_CODES } from "../../src/index";
import list from "./sdk-names.json";
import type { Entry, Name } from "./surface";
import { membersOf, valuesOf } from "./surface";

interface Word {
  readonly arguments?: readonly string[];
  readonly handler?: readonly string[];
  readonly on: string;
  readonly options?: readonly string[];
  readonly part: string;
  readonly word: string;
}
const words: readonly Word[] = list.names;

const SNAKE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u;
const camel = (word: string): string =>
  word.replace(/_(?<letter>[a-z0-9])/gu, (_, letter: string) =>
    letter.toUpperCase()
  );

/** Where TypeScript has the things that the list calls `on`: an entry of the package, and an exported type of it. */
const PLACES: Readonly<Record<string, readonly [Entry, string]>> = {
  client: ["root", "StraitClient"],
  declared_error: ["root", "WorkflowError"],
  job_context: ["root", "RunContext"],
  "job_context.data": ["root", "RunContext.data"],
  "job_context.log": ["root", "RunContext.log"],
  "job_context.memory": ["root", "RunContext.memory"],
  run: ["root", "RunHandle"],
  step: ["root", "Step"],
  step_info: ["root", "StepInfo"],
  strait_error: ["root", "StraitError"],
  test_run: ["testing", "TestRun"],
  test_worker: ["testing", "TestWorker"],
  test_workflow: ["testing", "testWorkflow"],
  worker: ["worker", "WorkerHandle"],
  workflow_context: ["root", "WorkflowContext"],
};

/** The exported types of options where the type of the function itself is a condition. */
const OPTION_TYPES = {
  browserRoute: { createBrowserRoute: "BrowserRouteOptions" },
  root: { defineApp: "App", defineJob: "JobDefinition", serve: "ServeOptions" },
  serve: { serve: "ServeOptions" },
  testing: {
    testWorker: "TestWorkerOptions",
    testWorkflow: "TestWorkflowOptions",
  },
  worker: { createWorker: "WorkerOptions" },
} as const;

const BRAND = "ids are texts; TypeScript gives each kind a type of its own";
const SPLIT = "a half of register, which is to replace it";
const PIPELINE = "a pipeline is configuration, and an SDK may leave it out";
const VALUE = "a constant, not a call";
const CLASS = "the class; its fields are in the list";
const OF_ERROR = "what every error of JavaScript has";
const EFFECT = "tells the kind of an error in Effect";

/**
 * What only this SDK has: `<on>.<name>` for a name, `<on>.<name>(<option>)` for an option. An entry that names nothing
 * fails too.
 */
const ONLY_TYPESCRIPT: Readonly<Record<string, string>> = {
  "client.app": "typeof app gives a reader the types without the code",
  "client.paginate": "a loop over the pages of a REST list",
  "client.subscribe": "the REST stream of a run without its types",
  "client.triggerAndWait": "a REST call and a wait, without types",
  "client.triggerMany(idempotencyKey)":
    "refused by the types, which name idempotencyKeys",
  "client.waitForRun": "a wait for a run of the REST calls",
  "declared_error.cause": OF_ERROR,
  "declared_error.name": OF_ERROR,
  "declared_error.stack": OF_ERROR,
  "package.DeploymentId": BRAND,
  "package.ENDED_RUN_STATUSES": VALUE,
  "package.EnvironmentId": BRAND,
  "package.EventSourceId": BRAND,
  "package.JobId": BRAND,
  "package.PROTOCOL_VERSION": VALUE,
  "package.PipelineId": BRAND,
  "package.ProjectId": BRAND,
  "package.RUN_STATUSES": VALUE,
  "package.RunId": BRAND,
  "package.SDK_ERROR_CODES": "the error_codes of the list",
  "package.SERVER_ERROR_CODES": VALUE,
  "package.SIGNATURE_TOLERANCE_SECONDS": VALUE,
  "package.ScheduleId": BRAND,
  "package.ServeConfigError": CLASS,
  "package.SignatureRefusal": CLASS,
  "package.StraitError": CLASS,
  "package.TestEngineError": CLASS,
  "package.WorkerError": CLASS,
  "package.WorkerId": BRAND,
  "package.WorkflowError": CLASS,
  "package.WorkflowId": BRAND,
  "package.createBrowserRoute":
    "the route that the React hooks call; another language has no hooks",
  "package.createClient(fetch)": "the fetch of a host that has its own",
  "package.createWorker(transport)": "the gRPC client of the runtime",
  "package.customSchema": "makes a Standard Schema, which is of TypeScript",
  "package.definePipeline": PIPELINE,
  "package.isRunEnded": "narrows the type of a status",
  "package.jobEndpointUrl": "for a job made with the REST calls",
  "package.registerPipeline": PIPELINE,
  "package.registerWorkflows": SPLIT,
  "package.serve(env)": "the environment of a host without process.env",
  "package.syncJobs": SPLIT,
  "strait_error._tag": EFFECT,
  "strait_error.cause": OF_ERROR,
  "strait_error.name": OF_ERROR,
  "strait_error.stack": OF_ERROR,
};

const ENTRIES = ["root", "browserRoute", "serve", "worker", "testing"] as const;

/** Every name that this SDK exports, as `<on>.<name>`. A function that two entries export is one. */
const exported = new Map<string, Name>([
  ...ENTRIES.flatMap((entry) =>
    [...valuesOf(entry, OPTION_TYPES[entry])].map(
      ([name, takes]) => [`package.${name}`, takes] as const
    )
  ),
  ...Object.entries(PLACES).flatMap(([on, [entry, type]]) =>
    [...membersOf(entry, type)].map(
      ([name, takes]) => [`${on}.${name}`, takes] as const
    )
  ),
]);
/** The REST calls keep the names of the API and are generated from its contract, so the list has none of them. */
for (const domain of membersOf("domains", "PromiseDomains").keys()) {
  exported.delete(`client.${domain}`);
}

/** The names with what each takes, as lines, so that a difference reads as one. */
const lines = (
  names: Iterable<readonly [name: string, takes: Name]>
): readonly string[] =>
  [...names]
    .filter(([name]) => ONLY_TYPESCRIPT[name] === undefined)
    .map(([name, takes]) => {
      const options = (takes.options ?? [])
        .filter((option) => ONLY_TYPESCRIPT[`${name}(${option})`] === undefined)
        .sort();
      return [
        name,
        takes.arguments === undefined ? "" : `(${takes.arguments.join(", ")})`,
        takes.handler === undefined
          ? ""
          : ` handler(${takes.handler.join(", ")})`,
        options.length === 0 ? "" : ` { ${options.join(", ")} }`,
      ].join("");
    })
    .sort();

describe("the names that every SDK shares", () => {
  test("the list and this SDK have the same names, arguments and options", () => {
    const wanted = words.map(
      ({ on, word, arguments: given, handler, options }) =>
        [
          `${on}.${camel(word)}`,
          {
            ...(given && { arguments: given.map(camel) }),
            ...(handler && { handler: handler.map(camel) }),
            ...(options && { options: options.map(camel) }),
          },
        ] as const
    );
    expect(lines(exported)).toEqual(lines(wanted));
  });

  test("the list has the error codes of the SDK", () => {
    const codes: readonly string[] = SDK_ERROR_CODES;
    expect([...codes].sort()).toEqual([...list.error_codes].sort());
  });

  test("the list stands alone: snake_case words, known parts and places, and no word twice", () => {
    const places = Object.keys(list.places);
    expect(Object.keys(PLACES).sort()).toEqual(
      places.filter((place) => place !== "package").sort()
    );
    for (const {
      arguments: given,
      handler,
      on,
      options,
      part,
      word,
    } of words) {
      expect(places).toContain(on);
      expect(list.parts).toContain(part);
      for (const each of [
        word,
        ...(given ?? []),
        ...(handler ?? []),
        ...(options ?? []),
      ]) {
        expect(each).toMatch(SNAKE);
      }
    }
    expect(new Set(words.map(({ on, word }) => `${on}.${word}`)).size).toBe(
      words.length
    );
    expect(new Set(words.map(({ part }) => part))).toEqual(new Set(list.parts));
  });

  test("a name that only TypeScript has exists, and is not in the list too", () => {
    const all = new Set(
      [...exported].flatMap(([name, { options = [] }]) => [
        name,
        ...options.map((option) => `${name}(${option})`),
      ])
    );
    const listed = new Set(
      words.flatMap(({ on, options = [], word }) => [
        `${on}.${camel(word)}`,
        ...options.map((option) => `${on}.${camel(word)}(${camel(option)})`),
      ])
    );
    for (const name of Object.keys(ONLY_TYPESCRIPT)) {
      expect(all).toContain(name);
      expect(listed).not.toContain(name);
    }
  });
});
