# Schema Patterns

## Branded Types for IDs

Entity identifiers should use branded types with namespace conventions to prevent type confusion across service boundaries.

```typescript
import { Schema } from "effect"

// UUID-based entity IDs
export const UserId = Schema.UUID.pipe(Schema.brand("@App/UserId"))
export type UserId = Schema.Schema.Type<typeof UserId>

export const OrganizationId = Schema.UUID.pipe(Schema.brand("@App/OrganizationId"))
export type OrganizationId = Schema.Schema.Type<typeof OrganizationId>

// Integer-based entity IDs
export const ProductId = Schema.Int.pipe(Schema.brand("@App/ProductId"))
export type ProductId = Schema.Schema.Type<typeof ProductId>

// String-based identifiers
export const ApiKey = Schema.String.pipe(Schema.brand("@App/ApiKey"))
export type ApiKey = Schema.Schema.Type<typeof ApiKey>
```

## Schema.Struct for Domain Types

Prefer structured schemas over TypeScript interfaces for domain entities:

```typescript
export const User = Schema.Struct({
    id: UserId,
    email: Schema.String,
    name: Schema.String,
    organizationId: OrganizationId,
    createdAt: Schema.DateTimeUtc,
    bio: Schema.Option(Schema.String),
})
export type User = Schema.Schema.Type<typeof User>
export type UserEncoded = Schema.Schema.Encoded<typeof User>
```

## Transforms

Use `Schema.transform` and `Schema.transformOrFail` for converting between types:

```typescript
// JSON parsing transform
const JsonFromString = Schema.transform(
    Schema.String,
    Schema.Unknown,
    {
        decode: (s) => JSON.parse(s),
        encode: (u) => JSON.stringify(u),
    }
)

// Comma-separated list
const CommaSeparated = Schema.transform(
    Schema.String,
    Schema.Array(Schema.String),
    {
        decode: (s) => s.split(",").map((x) => x.trim()),
        encode: (arr) => arr.join(","),
    }
)
```

## Schema.Class for Entities

When entities require methods, extend `Schema.Class`:

```typescript
export class User extends Schema.Class<User>("User")({
    id: UserId,
    email: Schema.String,
    name: Schema.String,
    role: Schema.Literal("admin", "member", "viewer"),
}) {
    get displayName() {
        return this.name || this.email
    }

    canEdit(resource: { ownerId: UserId }) {
        return this.role === "admin" || resource.ownerId === this.id
    }
}
```

## Annotations

Add metadata using `Schema.annotations`:

```typescript
const CreateUserInput = Schema.Struct({
    email: Schema.String.pipe(
        Schema.pattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/),
        Schema.annotations({ description: "User email address" })
    ),
    name: Schema.String.pipe(
        Schema.minLength(1),
        Schema.maxLength(100),
        Schema.annotations({ description: "User display name" })
    ),
})
```

## Optional Fields

Handle optional values properly:

```typescript
const UserProfile = Schema.Struct({
    // Optional field (may be absent)
    bio: Schema.optional(Schema.String),
    // Optional with default
    theme: Schema.optionalWith(Schema.String, { default: () => "light" }),
    // Nullable (database compatibility)
    avatar: Schema.NullOr(Schema.String),
})
```

## Union and Discriminated Unions

Use tagged unions for type-safe pattern matching:

```typescript
const PaymentMethod = Schema.Union(
    Schema.Struct({
        type: Schema.Literal("credit_card"),
        cardNumber: Schema.String,
        expiryMonth: Schema.Int,
        expiryYear: Schema.Int,
    }),
    Schema.Struct({
        type: Schema.Literal("bank_transfer"),
        iban: Schema.String,
        bankCode: Schema.String,
    }),
    Schema.Struct({
        type: Schema.Literal("crypto"),
        walletAddress: Schema.String,
        network: Schema.String,
    }),
)
```

## Enums and Literals

```typescript
// Small fixed sets - use Literal
const UserRole = Schema.Literal("admin", "member", "viewer")

// Larger runtime enums
enum OrderStatus {
    Pending = "pending",
    Processing = "processing",
    Shipped = "shipped",
    Delivered = "delivered",
    Cancelled = "cancelled",
}
const OrderStatusSchema = Schema.Enums(OrderStatus)
```

## Recursive Schemas

Handle hierarchical structures using `Schema.suspend`:

```typescript
type CategoryTree = {
    readonly name: string
    readonly children: readonly CategoryTree[]
}

const CategoryTree: Schema.Schema<CategoryTree> = Schema.Struct({
    name: Schema.String,
    children: Schema.Array(Schema.suspend(() => CategoryTree)),
})
```

## Decoding and Encoding

```typescript
// Parse raw data
const parseUser = Schema.decodeUnknown(User)
const user = yield* parseUser(rawData) // Effect<User, ParseError>

// Serialize for API/DB
const encodeUser = Schema.encode(User)
const encoded = yield* encodeUser(user) // Effect<UserEncoded, ParseError>
```
