# RPC & Cluster Patterns

## RpcGroup for API Organization

```typescript
import { Rpc, RpcGroup } from "@effect/rpc"

export const UserRpc = RpcGroup.make("User", {
    findById: Rpc.query({
        input: UserId,
        output: User,
        error: UserNotFoundError,
    }),
    create: Rpc.mutation({
        input: CreateUserInput,
        output: User,
        error: Schema.Union(UserCreateError, ValidationError),
    }),
})
```

### Query vs Mutation

- **Rpc.query** - Read operations, idempotent, cacheable
- **Rpc.mutation** - Write operations, may have side effects

## Error Unions in RPC

Always use explicit error unions:

```typescript
create: Rpc.mutation({
    input: CreateOrderInput,
    output: Order,
    error: Schema.Union(
        ValidationError,
        InsufficientInventoryError,
        PaymentFailedError,
    ),
})
```

## RPC Middleware for Authentication

```typescript
export class AuthMiddleware extends RpcMiddleware.Tag<AuthMiddleware>()(
    "AuthMiddleware",
    {
        provides: CurrentUser,
        failure: UnauthorizedError,
    }
) {}

export const ProtectedUserRpc = UserRpc.middleware(AuthMiddleware)
```

## Workflow Definition

```typescript
export const OrderFulfillmentWorkflow = Workflow.make({
    name: "OrderFulfillmentWorkflow",
    payload: {
        id: OrderId,
        orderId: OrderId,
        items: Schema.Array(OrderItem),
    },
    idempotencyKey: ({ orderId }) => orderId,
})
```

## Activity Patterns

Always include `success` and `error` schemas in Activity.make:

```typescript
yield* Activity.make({
    name: "SendEmail",
    success: EmailSentResult,
    error: Schema.Union(EmailDeliveryError, EmailTemplateError),
    execute: Effect.gen(function* () {
        return { messageId: "msg-123", sentAt: new Date() }
    }),
})
```

## ClusterCron for Scheduled Jobs

```typescript
export const DailyReportCron = ClusterCron.make({
    name: "DailyReportCron",
    schedule: "0 6 * * *",
})

export const DailyReportCronLayer = DailyReportCron.toLayer(
    Effect.fn("DailyReportCron")(function* () {
        yield* Effect.log("Starting daily report generation")
        const reports = yield* ReportService
        yield* reports.generateDailyReport()
    })
)
```
