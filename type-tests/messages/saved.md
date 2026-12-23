# What the compiler says of common mistakes

Saved by `bun run check:types --write` from `mistakes.ts`. Do not edit by hand.

## a job without an input schema

```ts
export const noInput = defineJob({ slug: "a" }, async () => null);
```

```text
TS2741: Property 'input' is missing in type '{ slug: string; }' but required in type 'JobDefinition<unknown, null>'.
```

## an output that does not match the schema

```ts
export const wrongOutput = defineJob({ slug: "a", input: z.object({}), output: z.object({ id: z.string() }) }, async () => ({ id: 1 }));
```

```text
TS2322: Type 'Promise<{ id: number; }>' is not assignable to type 'Promise<{ id: string; }> | { id: string; }'.
  Type 'Promise<{ id: number; }>' is not assignable to type 'Promise<{ id: string; }>'.
    Type '{ id: number; }' is not assignable to type '{ id: string; }'.
      Types of property 'id' are incompatible.
        Type 'number' is not assignable to type 'string'.
```

## a misspelled option of a job

```ts
export const wrongOption = defineJob({ slug: "a", inputs: z.object({}) }, async () => null);
```

```text
TS2561: Object literal may only specify known properties, but 'inputs' does not exist in type 'JobDefinition<unknown, null>'. Did you mean to write 'input'?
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
TS2739: Type 'WorkflowDefinition<{ orderId: string; email: string; last4: string; total: number; items: { sku: string; quantity: number; }[]; }, { readonly status: "declined" | "refused" | "shipped" | "sold-out"; readonly receiptId?: string; }, ...>' is missing the following properties from type 'Job<{}, unknown>': description, kind, run, schema, slug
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
TS2554: Expected 2 arguments, but got 1.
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
export const wrongUrl = createClient({ baseURL: "https://api.strait.dev" });
```

```text
TS2561: Object literal may only specify known properties, but 'baseURL' does not exist in type 'CreateClientOptions'. Did you mean to write 'baseUrl'?
```

## a workflow in the list of jobs

```ts
export const wrongList = serve({ jobs: [checkout] });
```

```text
TS2739: Type 'WorkflowDefinition<{ orderId: string; email: string; last4: string; total: number; items: { sku: string; quantity: number; }[]; }, { readonly status: "declined" | "refused" | "shipped" | "sold-out"; readonly receiptId?: string; }, ...>' is missing the following properties from type 'AnyServeJob': slug, run
```
