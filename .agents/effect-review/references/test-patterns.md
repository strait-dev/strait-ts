# Test Patterns Checklist

## 1. Use @effect/vitest

Always import from `@effect/vitest`, never plain `vitest`.

## 2. it.layer() for Test Setup

Use `it.layer(TestLayer)((it) => { ... })` for providing test dependencies. Never use `beforeAll`/`afterAll` for Effect service setup.

```typescript
const TestLayer = Layer.mergeAll(DatabaseTest, ServiceTest)

it.layer(TestLayer)((it) => {
  describe("findById", () => {
    it.scoped("returns project when found", () =>
      Effect.gen(function* () {
        const service = yield* MyService
        // ...
      })
    )
  })
})
```

## 3. it.scoped for Individual Tests

Inside an `it.layer()` block, use `it.scoped` for tests that need automatic resource cleanup.

## 4. Effect.either for Error Testing

Use `Effect.either` + `Either.isLeft()` to test error cases. Never use try/catch or `.catch()`.

```typescript
it.scoped("fails for invalid id", () =>
  Effect.gen(function* () {
    const result = yield* service.findById(invalidId).pipe(Effect.either)
    expect(Either.isLeft(result)).toBe(true)
    if (Either.isLeft(result)) {
      expect(result.left._tag).toBe("ResourceNotFound")
    }
  })
)
```

## 5. Factory Functions for Test Data

Use factory functions. Don't inline large object literals.

## 6. it.scoped.each for Parameterized Tests

```typescript
it.scoped.each([
  { platform: "ios", expected: "IOS" },
  { platform: "android", expected: "ANDROID" },
])("maps $platform correctly", ({ platform, expected }) =>
  Effect.gen(function* () {
    const result = yield* mapPlatform(platform)
    expect(result).toBe(expected)
  })
)
```

## 7. Test Layer Composition

```typescript
const TestLayer = MyService.Default.pipe(
  Layer.provide(MockRepository.Test),
  Layer.provide(DatabaseTest)
)
```

## 8. Coverage Assessment

- New service methods have corresponding test cases
- Error paths are tested (not just happy path)
- Edge cases are covered
- New error types are tested with `Effect.either` pattern
- Both success and failure scenarios for each public method
