# Error Patterns Checklist

## 1. Schema.TaggedError With HTTP Annotations

All errors reaching HTTP boundaries must use `Schema.TaggedError` with `HttpApiSchema.annotations`.

```typescript
// GOOD
export class ResourceNotFound extends Schema.TaggedError<ResourceNotFound>()(
  "@myorg/api/errors/ResourceNotFound",
  {
    type: Schema.optionalWith(ErrorType, { default: () => "invalid_request_error" as const }),
    message: Schema.optionalWith(Schema.String, { default: () => "The requested resource was not found." }),
    resource_type: Schema.String.pipe(Schema.optional),
    resource_id: Schema.String.pipe(Schema.optional),
  },
  HttpApiSchema.annotations({ status: 404, title: "Resource Not Found" })
) {}

// BAD
class NotFoundError extends Error {
  constructor(message: string) { super(message) }
}
```

## 2. Reverse Domain Notation for Tags

```typescript
// GOOD
"@myorg/api/errors/ResourceNotFound"

// BAD
"ResourceNotFound"
"NotFoundError"
```

## 3. Static Factory Methods

```typescript
export class ResourceNotFound extends Schema.TaggedError<ResourceNotFound>()(...) {
  static fromId(resourceType: string, id: string) {
    return new ResourceNotFound({
      message: `No such ${resourceType}: '${id}'`,
      resource_type: resourceType,
      resource_id: id,
    })
  }
}
```

## 4. Rich Context Fields

```typescript
// GOOD
new PaymentProcessingError({
  message: `Failed to process payment for subscription ${subscriptionId}`,
  subscriptionId,
  provider,
  cause: originalError,
})

// BAD
new PaymentProcessingError({ message: "Payment failed" })
```

## 5. catchTag/catchTags Only

Never use `catchAll` or `mapError`. Always handle specific error tags.

## 6. Explicit Error Types

```typescript
// GOOD
Effect<Paywall, PaywallNotFoundError | PaywallArchived | Unauthorized>

// BAD
Effect<Paywall, Error>
Effect<Paywall, unknown>
```

## 7. Don't Catch HTTP-Annotated Errors

Let errors with `HttpApiSchema.annotations` propagate to the HTTP layer for automatic status code mapping.

## 8. Fire-and-Forget for Non-Critical Operations

```typescript
yield* db.execute(...).pipe(
  Effect.tapError((e) => Effect.logWarning("Failed to update", { error: e })),
  Effect.ignore
)
```
