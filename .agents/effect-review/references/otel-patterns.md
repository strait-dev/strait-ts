# OTEL / Observability Patterns Checklist

## 1. Effect.fn With Trace Names

`Effect.fn` replaces the pattern where an arrow function wraps `Effect.gen`. It does NOT apply to bare `Effect.gen` calls without a wrapping function. It also does NOT apply in `.test.ts` files.

```typescript
// BAD - arrow function wrapping Effect.gen
const findById = (productId: ProductId) => Effect.gen(function* () {
  // no trace name, anonymous span
})

// GOOD - Effect.fn replaces the arrow function wrapper
const findById = Effect.fn("ProductRepository.findById")(function* (
  productId: ProductId,
  organizationId: OrganizationId
) {
  yield* Effect.annotateCurrentSpan("productId", productId)
})

// FINE - bare Effect.gen without wrapping function
yield* Effect.gen(function* () {
  const user = yield* UserService
})
```

### Naming Convention: `ServiceName.methodName`

## 2. annotateCurrentSpan With Essential Data

**Do annotate:** Entity IDs, action being performed, key discriminators, counts when relevant
**Don't annotate:** PII, secrets, large payloads, step-by-step progress counters

## 3. Structured Logging

Use `Effect.log` / `Effect.logInfo` / `Effect.logWarning` / `Effect.logError`. Never `console.log`.

## 4. Error Spans

Errors should carry enough context for debugging without needing to look at other spans.

```typescript
// GOOD
new ResourceNotFound({
  message: `No such paywall: '${paywallId}'`,
  resource_type: "paywall",
  resource_id: String(paywallId),
})

// BAD
new ResourceNotFound({ message: "Not found" })
```

## 5. Effect.withSpan for Non-fn Contexts

```typescript
const result = yield* someEffect.pipe(
  Effect.withSpan("OrgResolver.fromProject", {
    attributes: { projectId, scope }
  })
)
```
