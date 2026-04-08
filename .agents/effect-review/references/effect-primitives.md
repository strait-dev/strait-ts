# Effect Primitives Checklist

## 1. Effect Array/HashMap Over Native

Use `Array` from `effect` for functional array operations in Effect code. Use `HashMap` for key-value lookups instead of plain objects or `Map`.

```typescript
// GOOD
import { Array, HashMap } from "effect"
const ids = Array.map(items, (item) => item.id)
const lookup = HashMap.fromIterable(items.map((i) => [i.id, i]))

// BAD
const ids = items.map((item) => item.id) // native .map in Effect service code
```

## 2. Effect.forEach Over For Loops

Any loop body that performs an Effect must use `Effect.forEach`. Supports `concurrency` option for parallel execution.

```typescript
// GOOD
yield* Effect.forEach(users, (user) => sendNotification(user), { concurrency: 5 })

// BAD
for (const user of users) {
  yield* sendNotification(user)
}
```

## 3. Match Over Switch Statements

All `switch` statements on discriminated unions or string literals should use `Match.value()` or `Match.type<T>()` with `Match.exhaustive`.

```typescript
// GOOD
import { Match } from "effect"
const result = Match.value(platform).pipe(
  Match.when("IOS", () => "ios" as const),
  Match.when("ANDROID", () => "android" as const),
  Match.exhaustive
)

// BAD
switch (platform) {
  case "IOS": return "ios"
  case "ANDROID": return "android"
}
```

## 4. Option Over Optional Chaining

In Effect services and domain types, prefer `Option<T>` over `T | null | undefined`. Use `Option.match`, `Option.map`, `Option.getOrElse` instead of `?.` chains.

Note: `?.` is acceptable in React components and non-Effect utility code.

## 5. Effect Schema Over Zod/Manual Validation

All runtime validation should use `Schema` from `effect`. No Zod imports. No manual `typeof`/`instanceof` guards for data parsing.

## 6. Layer.provide Not Effect.provide

Dependencies should be composed via `Layer` in service definitions, not via `Effect.provide` at call sites. Exception: infrastructure bindings in entry points.

## 7. No try/catch

Everything uses Effect error channel. No `try { } catch { }` blocks in Effect code.

```typescript
// GOOD
yield* Effect.tryPromise({
  try: () => fetch(url),
  catch: (e) => new FetchError({ cause: e })
})

// BAD
try {
  const res = await fetch(url)
} catch (e) {
  throw new Error("fetch failed")
}
```

## 8. No Promise-Based Code

Service methods return `Effect`, not `Promise`. No `async/await` in Effect service implementations.
