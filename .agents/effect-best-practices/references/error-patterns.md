# Error Patterns

## Why Explicit Error Types?

Generic errors like `BadRequestError` or `NotFoundError` seem convenient but create problems:

| Generic Error | Problems |
|--------------|----------|
| `NotFoundError` | Which resource? How should frontend recover? |
| `BadRequestError` | What's invalid? Can user fix it? |
| `UnauthorizedError` | Session expired? Wrong credentials? Missing permission? |
| `InternalServerError` | Retryable? User action needed? |

**Explicit errors enable:**
1. **Specific UI messages** - "Your session expired" vs generic "Unauthorized"
2. **Targeted recovery** - Refresh token vs show login page
3. **Better observability** - Group errors by specific type in dashboards
4. **Type-safe handling** - `catchTag("SessionExpiredError")` vs generic catch

## Schema.TaggedError for All Errors

**Always use `Schema.TaggedError`** for defining errors. This provides:

1. **Serialization** - Errors can be sent over RPC/network
2. **Type safety** - `_tag` discriminator enables `catchTag`
3. **Consistent structure** - All errors have predictable shape
4. **HTTP status mapping** - Via `HttpApiSchema.annotations`

### Basic Error Definition

```typescript
import { Schema } from "effect"
import { HttpApiSchema } from "@effect/platform"

export class UserNotFoundError extends Schema.TaggedError<UserNotFoundError>()(
    "UserNotFoundError",
    {
        userId: UserId,
        message: Schema.String,
    },
    HttpApiSchema.annotations({ status: 404 }),
) {}

export class UserCreateError extends Schema.TaggedError<UserCreateError>()(
    "UserCreateError",
    {
        message: Schema.String,
        cause: Schema.optional(Schema.String),
    },
    HttpApiSchema.annotations({ status: 400 }),
) {}
```

### Required Fields

Every error should have:
- `message: Schema.String` - Human-readable description
- Relevant context fields (IDs, etc.)
- Optional `cause: Schema.optional(Schema.String)` for error chains

## Error Handling with catchTag/catchTags

**Never use `catchAll` or `mapError`** when you can use `catchTag`/`catchTags`. These preserve type information and enable precise error handling.

### catchTag for Single Error Types

```typescript
const findUser = Effect.fn("UserService.findUser")(function* (id: UserId) {
    return yield* repo.findById(id).pipe(
        Effect.catchTag("DatabaseError", (err) =>
            Effect.fail(new UserNotFoundError({
                userId: id,
                message: `Database lookup failed: ${err.message}`,
            }))
        ),
    )
})
```

### catchTags for Multiple Error Types

```typescript
const processOrder = Effect.fn("OrderService.processOrder")(function* (input: OrderInput) {
    return yield* validateAndProcess(input).pipe(
        Effect.catchTags({
            ValidationError: (err) =>
                Effect.fail(new OrderValidationError({
                    message: err.message,
                    field: err.field,
                })),
            PaymentError: (err) =>
                Effect.fail(new OrderPaymentError({
                    message: `Payment failed: ${err.message}`,
                    code: err.code,
                })),
        }),
    )
})
```

### Why Not catchAll?

```typescript
// WRONG - Loses type information
yield* effect.pipe(
    Effect.catchAll((err) =>
        Effect.fail(new InternalServerError({ message: "Something failed" }))
    )
)
```

## Error Remapping Pattern

Create reusable error remapping functions for common transformations:

```typescript
export const withRemapDbErrors = <A, E, R>(
    effect: Effect.Effect<A, E | DatabaseError | ConnectionError, R>,
    context: { entityType: string; entityId: string }
): Effect.Effect<A, E | EntityNotFoundError | ServiceUnavailableError, R> =>
    effect.pipe(
        Effect.catchTag("DatabaseError", (err) =>
            Effect.fail(new EntityNotFoundError({
                entityType: context.entityType,
                entityId: context.entityId,
                message: `${context.entityType} not found`,
            }))
        ),
        Effect.catchTag("ConnectionError", (err) =>
            Effect.fail(new ServiceUnavailableError({
                message: "Database connection unavailable",
                cause: err.message,
            }))
        ),
    )
```

## Retryable Errors Pattern

For errors that may be transient, add a `retryable` property:

```typescript
export class ServiceUnavailableError extends Schema.TaggedError<ServiceUnavailableError>()(
    "ServiceUnavailableError",
    {
        message: Schema.String,
        cause: Schema.optional(Schema.String),
        retryable: Schema.optionalWith(Schema.Boolean, { default: () => true }),
    },
    HttpApiSchema.annotations({ status: 503 }),
) {}
```

### Retry Based on Error Property

```typescript
const withRetry = <A, E extends { retryable?: boolean }, R>(
    effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
    effect.pipe(
        Effect.retry(
            Schedule.exponential("100 millis").pipe(
                Schedule.intersect(Schedule.recurs(3)),
                Schedule.whileInput((err: E) => err.retryable === true),
            )
        ),
    )
```

## Error Unions for Activities

When defining workflow activities, use explicit error unions:

```typescript
export type GetChannelMembersError =
    | DatabaseError
    | ChannelNotFoundError
```

## Error Logging

Log errors with structured context:

```typescript
const processWithLogging = Effect.fn("OrderService.process")(function* (orderId: OrderId) {
    return yield* processOrder(orderId).pipe(
        Effect.tapError((err) =>
            Effect.log("Order processing failed", {
                orderId,
                errorTag: err._tag,
                errorMessage: err.message,
            })
        ),
    )
})
```
