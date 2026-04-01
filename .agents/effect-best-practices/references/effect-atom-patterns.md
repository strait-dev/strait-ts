# Effect Atom Patterns

## Creating Atoms

```typescript
import { Atom } from "@effect-atom/atom-react"

const countAtom = Atom.make(0)
const persistentCountAtom = Atom.make(0).pipe(Atom.keepAlive)
```

**Rule:** Use `Atom.keepAlive` for global state that should persist across component unmounts.

### Derived Atoms

```typescript
const doubleCountAtom = Atom.make((get) => get(countAtom) * 2)
const tripleCountAtom = Atom.map(countAtom, (count) => count * 3)
```

### Atoms with Side Effects

```typescript
const scrollYAtom = Atom.make((get) => {
    const onScroll = () => get.setSelf(window.scrollY)
    window.addEventListener("scroll", onScroll)
    get.addFinalizer(() => window.removeEventListener("scroll", onScroll))
    return window.scrollY
}).pipe(Atom.keepAlive)
```

## Atom Families

```typescript
const replyToMessageAtomFamily = Atom.family((channelId: string) =>
    Atom.make<string | null>(null).pipe(Atom.keepAlive)
)
```

## React Integration

```typescript
import { useAtomValue, useAtomSet, useAtom, useAtomMount } from "@effect-atom/atom-react"

function Counter() {
    const count = useAtomValue(countAtom)           // Read only
    const setCount = useAtomSet(countAtom)          // Write only
    const [value, setValue] = useAtom(countAtom)    // Read + write
    return <button onClick={() => setCount((c) => c + 1)}>{count}</button>
}

function App() {
    useAtomMount(keyboardShortcutsAtom) // Activate without reading
    return <>{children}</>
}
```

## Handling Results with Result.builder

```typescript
function UserProfile() {
    const userResult = useAtomValue(userAtom)

    return Result.builder(userResult)
        .onInitial(() => <div>Loading...</div>)
        .onErrorTag("NotFoundError", () => <div>User not found</div>)
        .onError((error) => <div>Error: {error.message}</div>)
        .onSuccess((user) => <div>Hello, {user.name}</div>)
        .render()
}
```

## React Mutations

Derive loading state from `result.waiting`:

```typescript
const [result, mutate] = useAtom(myMutation, { mode: "promise" })
const isLoading = result.waiting

const handleSubmit = async () => {
    try {
        await mutate(payload)
        onSuccess?.()
    } catch (err) {
        showError(err)
    }
}
```

## Dialog Pattern

Move mutation logic INTO dialog components:

```typescript
function ArchivePaywallDialog({ paywall, onSuccess }: Props) {
    const [result, archivePaywall] = useAtom(archivePaywallMutation, { mode: "promise" })
    const isLoading = result.waiting

    const handleArchive = async () => {
        try {
            await archivePaywall({ paywallId: paywall.id })
            toast.success("Paywall archived")
            onSuccess?.()
        } catch (err) {
            toast.error("Failed to archive paywall")
        }
    }

    return (
        <AlertDialog>...</AlertDialog>
    )
}
```

## Cache Invalidation with reactivityKeys

```typescript
const archivePaywallMutation = Atom.make(
    Effect.fn(function* (payload: { paywallId: string }) {
        yield* paywallService.archive(payload.paywallId)
    }),
    { reactivityKeys: ["paywalls"] }
)

const paywallsAtom = Atom.make(
    Effect.fn(function* () {
        return yield* paywallService.list()
    }),
    { reactivityKeys: ["paywalls"] }
)
```

## Anti-Patterns

- FORBIDDEN: Creating atoms inside components
- FORBIDDEN: Imperative Atom.update from React (use hooks instead)
- FORBIDDEN: Missing finalizers for event listeners
- FORBIDDEN: Missing keepAlive for global state
- FORBIDDEN: Ignoring Result types
- FORBIDDEN: Updating state during render
- FORBIDDEN: useState for mutation loading state
- FORBIDDEN: Mutations in parent components (dialog should own them)
