# What the compiler says of common mistakes

Saved by `bun run check:types --write` from `mistakes.ts`. Do not edit by hand.

## a job without an input schema

```ts
export const noInput = defineJob({ slug: "a" }, async () => null);
```

```text
TS2345: Argument of type '{ slug: "a"; }' is not assignable to parameter of type 'JobDefinition<"a", AnySchema, undefined, readonly [], undefined, undefined> & { readonly output?: undefined; }'.
  Property 'input' is missing in type '{ slug: "a"; }' but required in type 'JobDefinition<"a", AnySchema, undefined, readonly [], undefined, undefined>'.
```

## an output that does not match the schema

```ts
export const wrongOutput = defineJob({ slug: "a", input: z.object({}), output: z.object({ id: z.string() }) }, async () => ({ id: 1 }));
```

```text
TS2322: Type 'Promise<{ id: 1; }>' is not assignable to type 'OrPromise<{ id: 1; }, { id: string; }>'.
  Type 'Promise<{ id: 1; }>' is not assignable to type 'Promise<Checked<{ id: 1; }, { id: string; }>>'.
    Type '{ id: 1; }' is not assignable to type 'Checked<{ id: 1; }, { id: string; }>'.
      Property '"the output must be"' is missing in type '{ id: 1; }' but required in type '{ readonly "the output must be": { id: string; }; }'.
```

## a misspelled option of a job

```ts
export const wrongOption = defineJob({ slug: "a", inputs: z.object({}) }, async () => null);
```

```text
TS2561: Object literal may only specify known properties, but 'inputs' does not exist in type 'JobDefinition<string, AnySchema, undefined, readonly [], undefined, undefined> & { readonly output?: undefined; }'. Did you mean to write 'input'?
```

## the input of a job without a field

```ts
export const missingField = testJob(sendReceipt, { orderId: "o_1" });
```

```text
TS2741: Property 'email' is missing in type '{ orderId: string; }' but required in type '{ orderId: string; email: string; }'.
```

## the input of a child workflow with a wrong type

```ts
export const wrongChild = step.invoke("reserve", reserveStock, { orderId: 1, items: [] });
```

```text
TS2322: Type 'number' is not assignable to type 'string'.
```

## a workflow given to a function that takes a job

```ts
export const notAJob = testJob(checkout, {});
```

```text
TS2345: Argument of type '{}' is not assignable to parameter of type '"this is a workflow: test it with testWorkflow"'.
```

## a duration written in words

```ts
export const words = step.sleep("wait", "3 days");
```

```text
TS2345: Argument of type '"3 days"' is not assignable to parameter of type 'Duration'.
```

## a test of a workflow without its input

```ts
export const noTestInput = testWorkflow(checkout);
```

```text
TS2554: Expected 2-3 arguments, but got 1.
```

## an error thrown without its data

```ts
export const noData = new CardDeclined();
```

```text
TS2554: Expected 1-2 arguments, but got 0.
```

## a declared error with a wrong option

```ts
export const wrongRetry = defineError("late", { retry: 3 });
```

```text
TS2322: Type 'number' is not assignable to type 'boolean | undefined'.
```

## a misspelled option of the client

```ts
export const wrongUrl = createClient({ apiURL: "https://api.strait.dev" });
```

```text
TS2561: Object literal may only specify known properties, but 'apiURL' does not exist in type 'CreateClientOptions'. Did you mean to write 'apiUrl'?
```

## a workflow in the list of jobs

```ts
export const wrongList = serve({ jobs: [checkout] });
```

```text
TS2353: Object literal may only specify known properties, and 'jobs' does not exist in type 'AWorkflowIsInJobsPutItInWorkflows'.
```

## a slug given to trigger in place of a job

```ts
export const slugOfAJob = createClient().trigger("send-receipt", { orderId: "o_1", email: "a@example.com" });
```

```text
TS2345: Argument of type 'string' is not assignable to parameter of type 'AnyJob | AnyWorkflow'.
```

## a job option in the trigger of a workflow

```ts
export const jobOption = createClient().trigger(reserveStock, { orderId: "o_1", items: [] }, { tags: { from: "web" } });
```

```text
TS2353: Object literal may only specify known properties, and 'from' does not exist in type 'OnlyAJobTakesThisOption'.
```

## a client that was given a job in place of the type of an app

```ts
export const jobAsApp = createClient<typeof sendReceipt>();
```

```text
TS2739: Type 'Job<"send-receipt", { orderId: string; email: string; }, { receiptId: string; }, readonly [], { receiptId: string; }, "always">' is missing the following properties from type 'App<readonly AnyJob[], readonly AnyWorkflow[], readonly AnyEvent[]>': events, jobs, workflows
```

## a job with a debounce window and a batch

```ts
export const twoWindows = defineJob({ slug: "a", input: z.object({}), debounce: "10s", batch: { window: "10s" } }, async () => null);
```

```text
TS2322: Type '{ window: "10s"; }' is not assignable to type '{ readonly window: "10s"; } & AJobHasDebounceOrBatchNotBoth'.
  Property '"~mistake"' is missing in type '{ window: "10s"; }' but required in type 'AJobHasDebounceOrBatchNotBoth'.
```

## a schedule without its input

```ts
export const noInputOfSchedule = defineJob({ slug: "a", input: z.object({ id: z.string() }), schedules: { nightly: { cron: "@daily" } } }, async () => null);
```

```text
TS2322: Type '{ cron: string; }' is not assignable to type 'Schedule<NoInfer<{ id: string; }>>'.
  Property 'input' is missing in type '{ cron: string; }' but required in type '{ readonly input: NoInfer<{ id: string; }>; }'.
```

## an app registered for serve() and for a worker

```ts
export const twoPlaces = register(createClient(), defineApp({ jobs: [sendReceipt] }), { url: "https://a.example.com", worker: true });
```

```text
TS2345: Argument of type '{ url: string; worker: true; }' is not assignable to parameter of type 'RegisterOptions'.
  Types of property 'url' are incompatible.
    Type 'string' is not assignable to type 'PassUrlForServeOrWorkerNotBoth'.
```
