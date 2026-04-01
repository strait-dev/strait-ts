# Observability Patterns

## Structured Logging with Effect.log

**Always use Effect.log** instead of console.log.

```typescript
yield* Effect.log("Processing started")
yield* Effect.log("Processing order", { orderId, userId, amount })

yield* Effect.logDebug("Cache lookup", { key, hit: true })
yield* Effect.logInfo("User logged in", { userId })
yield* Effect.logWarning("Rate limit approaching", { current: 95, limit: 100 })
yield* Effect.logError("Payment failed", { orderId, reason: error.message })
yield* Effect.logFatal("Database connection lost")
```

## Effect.fn for Automatic Tracing

**Always use Effect.fn** for service methods:

```typescript
const findById = Effect.fn("UserService.findById")(function* (id: UserId) {
    // Automatic span creation
})

const processPayment = Effect.fn("PaymentService.processPayment")(
    function* (orderId: OrderId, amount: number) {
        // ...
    }
)
```

### Naming Convention: `ServiceName.methodName`

## Span Annotations

**Do annotate:** Entity IDs, important business values, error context
**Don't annotate:** Step-by-step progress, individual item details, sensitive data

```typescript
const processOrder = Effect.fn("OrderService.process")(function* (orderId: OrderId) {
    yield* Effect.annotateCurrentSpan("orderId", orderId)
    yield* Effect.annotateCurrentSpan("userId", order.userId)
    yield* Effect.annotateCurrentSpan("totalAmount", order.total)
})
```

## Metrics

### Counter

```typescript
const ordersProcessed = Metric.counter("orders_processed", {
    description: "Total orders processed",
})

yield* Metric.increment(ordersProcessed)
```

### Counter with Tags

```typescript
yield* Metric.increment(httpRequests).pipe(
    Metric.tagged("method", request.method),
    Metric.tagged("status", String(response.status)),
)
```

### Gauge

```typescript
const activeConnections = Metric.gauge("active_connections")
yield* Metric.set(activeConnections, connectionCount)
```

### Histogram

```typescript
const requestDuration = Metric.histogram("request_duration_ms", {
    boundaries: [10, 50, 100, 250, 500, 1000, 2500, 5000],
})
yield* Metric.update(requestDuration, durationMs)
```

## Configuration with Config

```typescript
const config = Config.all({
    port: Config.integer("PORT").pipe(Config.withDefault(3000)),
    host: Config.string("HOST").pipe(Config.withDefault("localhost")),
    env: Config.literal("development", "staging", "production")("NODE_ENV"),
})

// Redacted config for secrets
const secretConfig = Config.all({
    apiKey: Config.redacted("API_KEY"),
    dbPassword: Config.redacted("DB_PASSWORD"),
})
```

## Log Level Configuration

```typescript
const LoggerLive = Layer.unwrapEffect(
    Effect.gen(function* () {
        const level = yield* Config.literal(
            "debug", "info", "warning", "error"
        )("LOG_LEVEL").pipe(Config.withDefault("info"))

        const logLevel = {
            debug: LogLevel.Debug,
            info: LogLevel.Info,
            warning: LogLevel.Warning,
            error: LogLevel.Error,
        }[level]

        return Logger.minimumLogLevel(logLevel)
    })
)
```
