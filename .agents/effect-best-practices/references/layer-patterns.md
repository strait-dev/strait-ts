# Layer Patterns

## Dependencies in Effect.Service

**Critical rule:** Always declare dependencies in the `dependencies` array of `Effect.Service`.

### Correct Pattern

```typescript
export class OrderService extends Effect.Service<OrderService>()("OrderService", {
    accessors: true,
    dependencies: [
        UserService.Default,
        ProductService.Default,
    ],
    effect: Effect.gen(function* () {
        const users = yield* UserService
        const products = yield* ProductService
        return { /* methods */ }
    }),
}) {}

const AppLive = Layer.mergeAll(
    OrderService.Default,
    NotificationService.Default,
)
```

### Wrong Pattern (Leaked Dependencies)

```typescript
// WRONG - Dependencies not declared
export class OrderService extends Effect.Service<OrderService>()("OrderService", {
    accessors: true,
    effect: Effect.gen(function* () {
        const users = yield* UserService // Not in dependencies!
    }),
}) {}
```

## Layer.mergeAll Over Nested Provides

```typescript
// CORRECT - Flat composition
const ServicesLive = Layer.mergeAll(
    UserService.Default,
    OrderService.Default,
    ProductService.Default,
)

const InfrastructureLive = Layer.mergeAll(
    DatabaseLive,
    RedisLive,
    HttpClientLive,
)

const AppLive = ServicesLive.pipe(
    Layer.provide(InfrastructureLive),
)
```

```typescript
// WRONG - Deeply nested
const AppLive = UserService.Default.pipe(
    Layer.provide(
        OrderService.Default.pipe(
            Layer.provide(
                ProductService.Default.pipe(
                    Layer.provide(DatabaseLive),
                ),
            ),
        ),
    ),
)
```

## Layer.provideMerge for Sequential Composition

```typescript
// CORRECT - provideMerge chains for incremental composition
const MainLive = DatabaseLive.pipe(
    Layer.provideMerge(ProxyConfigService.Default),
    Layer.provideMerge(LoggerLive),
    Layer.provideMerge(CacheLive),
)

// WRONG - Multiple Layer.provide calls create nested types
const MainLive = DatabaseLive.pipe(
    Layer.provide(ProxyConfigService.Default),
    Layer.provide(LoggerLive),
    Layer.provide(CacheLive),
)
```

## Layer Deduplication Benefits

Layers automatically memoize construction - the same service is instantiated only once.

```typescript
const RepoLive = Layer.mergeAll(
    UserRepo.Default,   // requires DatabaseLive
    OrderRepo.Default,  // requires DatabaseLive
)

const AppLive = RepoLive.pipe(
    Layer.provide(DatabaseLive), // Single instance shared
)
```

## layerConfig Pattern

```typescript
export class ElectricEventQueue extends Effect.Service<ElectricEventQueue>()(
    "ElectricEventQueue",
    {
        accessors: true,
        effect: Effect.gen(function* () {
            return { /* methods */ }
        }),
    }
) {
    static readonly layerConfig = (
        config: Config.Config.Wrap<EventQueueConfig>,
    ): Layer.Layer<ElectricEventQueue, ConfigError.ConfigError> =>
        Layer.unwrapEffect(
            Config.unwrap(config).pipe(
                Effect.map((cfg) =>
                    Layer.succeed(
                        ElectricEventQueue,
                        new ElectricEventQueueImpl(cfg)
                    )
                )
            )
        )
}
```

## Scoped Layers

For resources that need cleanup:

```typescript
const DatabaseConnectionLive = Layer.scoped(
    DatabaseConnection,
    Effect.acquireRelease(
        Effect.gen(function* () {
            const pool = yield* createPool(config)
            yield* Effect.log("Database pool created")
            return pool
        }),
        (pool) =>
            Effect.gen(function* () {
                yield* pool.end()
                yield* Effect.log("Database pool closed")
            }).pipe(Effect.orDie)
    )
)
```

## Testing Layer Composition

```typescript
export const TestLive = Layer.mergeAll(
    UserServiceTest,
    OrderServiceTest,
    ProductServiceTest,
).pipe(
    Layer.provide(InMemoryDatabaseLive),
)
```

## Layer Naming Conventions

- `ServiceLive` - Production implementation
- `ServiceTest` - Test/mock implementation
- `ServiceLayer` - Generic layer (rare)
