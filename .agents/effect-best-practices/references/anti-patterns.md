# Anti-Patterns (Forbidden)

These patterns are **never acceptable** in Effect-TS code.

## FORBIDDEN: Effect.runSync/runPromise Inside Services

```typescript
// FORBIDDEN
const findById = (id: UserId) => {
    const user = Effect.runSync(repo.findById(id))
    return user
}
```

**Why:** Breaks Effect's composition model, loses error handling, can't be tested, loses tracing.

**Correct:**
```typescript
const findById = Effect.fn("UserService.findById")(function* (id: UserId) {
    return yield* repo.findById(id)
})
```

## FORBIDDEN: throw Inside Effect.gen

```typescript
// FORBIDDEN
yield* Effect.gen(function* () {
    const user = yield* repo.findById(id)
    if (!user) {
        throw new Error("User not found")
    }
})
```

**Correct:**
```typescript
yield* Effect.gen(function* () {
    const user = yield* repo.findById(id)
    if (!user) {
        return yield* Effect.fail(new UserNotFoundError({ userId: id, message: "Not found" }))
    }
    return user
})
```

## FORBIDDEN: catchAll Losing Type Information

```typescript
// FORBIDDEN
yield* someEffect.pipe(
    Effect.catchAll((err) =>
        Effect.fail(new GenericError({ message: "Something failed" }))
    )
)
```

**Correct:**
```typescript
yield* someEffect.pipe(
    Effect.catchTags({
        DatabaseError: (err) => Effect.fail(new ServiceUnavailableError({ message: err.message })),
        ValidationError: (err) => Effect.fail(new BadRequestError({ message: err.message })),
    }),
)
```

## FORBIDDEN: any/unknown Casts

```typescript
// FORBIDDEN
const data = someValue as any
const result = (await fetch(url)) as unknown as MyType
```

**Correct:**
```typescript
const result = yield* Schema.decodeUnknown(MyType)(someValue)
```

## FORBIDDEN: Promise in Service Signatures

```typescript
// FORBIDDEN
return {
    findById: async (id: UserId): Promise<User> => { /* ... */ }
}
```

**Correct:**
```typescript
const findById = Effect.fn("UserService.findById")(
    function* (id: UserId): Effect.Effect<User, UserNotFoundError> { /* ... */ }
)
```

## FORBIDDEN: console.log

```typescript
// FORBIDDEN
console.log("Processing order:", orderId)
```

**Correct:**
```typescript
yield* Effect.log("Processing order", { orderId })
```

## FORBIDDEN: process.env Directly

```typescript
// FORBIDDEN
const apiKey = process.env.API_KEY
```

**Correct:**
```typescript
const config = yield* Config.all({
    apiKey: Config.redacted("API_KEY"),
    port: Config.integer("PORT").pipe(Config.withDefault(3000)),
})
```

## FORBIDDEN: null/undefined in Domain Types

```typescript
// FORBIDDEN
type User = {
    name: string
    bio: string | null
}
```

**Correct:**
```typescript
const User = Schema.Struct({
    name: Schema.String,
    bio: Schema.Option(Schema.String),
})
```

## FORBIDDEN: Option.getOrThrow

```typescript
// FORBIDDEN
const user = Option.getOrThrow(maybeUser)
```

**Correct:**
```typescript
yield* Option.match(maybeUser, {
    onNone: () => Effect.fail(new UserNotFoundError({ userId, message: "Not found" })),
    onSome: Effect.succeed,
})
```

## FORBIDDEN: Context.Tag for Business Services

```typescript
// FORBIDDEN
export class UserService extends Context.Tag("UserService")<
    UserService,
    { findById: (id: UserId) => Effect.Effect<User, UserNotFoundError> }
>() {}
```

**Correct:**
```typescript
export class UserService extends Effect.Service<UserService>()("UserService", {
    accessors: true,
    dependencies: [...],
    effect: Effect.gen(function* () { ... }),
}) {}
```

## FORBIDDEN: Ignoring Errors with orDie

```typescript
// FORBIDDEN (in most cases)
yield* someEffect.pipe(Effect.orDie)
```

**Acceptable exceptions:** Truly unrecoverable situations, test setup code.

## FORBIDDEN: mapError Instead of catchTag

```typescript
// FORBIDDEN
yield* effect.pipe(
    Effect.mapError((err) => new GenericError({ message: String(err) }))
)
```

**Correct:**
```typescript
yield* effect.pipe(
    Effect.catchTag("SpecificError", (err) =>
        Effect.fail(new MappedError({ message: err.message }))
    ),
)
```

## FORBIDDEN: Mixing Effect and Promise Chains

```typescript
// FORBIDDEN
const result = await someEffect.pipe(
    Effect.runPromise,
).then(data => {
    return Effect.runPromise(anotherEffect(data))
})
```

**Correct:**
```typescript
const program = Effect.gen(function* () {
    const data = yield* someEffect
    return yield* anotherEffect(data)
})
const result = await Effect.runPromise(program)
```

## FORBIDDEN: Mutable State Without Ref

```typescript
// FORBIDDEN
let counter = 0
const increment = Effect.sync(() => { counter++ })
```

**Correct:**
```typescript
const program = Effect.gen(function* () {
    const counter = yield* Ref.make(0)
    yield* Ref.update(counter, (n) => n + 1)
    return yield* Ref.get(counter)
})
```

## FORBIDDEN: Using Date.now() or new Date() Directly

```typescript
// FORBIDDEN
const now = new Date()
const timestamp = Date.now()
```

**Correct:**
```typescript
const now = yield* Clock.currentTimeMillis
```
