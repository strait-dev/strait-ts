# Effect-Atom Patterns Checklist

## 1. Use Typesafe Clients (AtomHttpApi or AtomRpc)

API calls to own Effect backends should go through a typesafe client. Raw `fetch`/`axios` is acceptable for third-party/external APIs.

## 2. Query Atoms for Data Fetching

Data fetching should use `AtomHttpApi.query()`, NOT `useState` + `useEffect` + `fetch`.

## 3. Mutation Atoms for Write Operations

Mutations should use `AtomHttpApi.mutation()`.

## 4. Consuming Queries - useAtomValue + Result.builder

```typescript
function UsersList() {
  const result = useAtomValue(usersAtom)
  return Result.builder(result)
    .onInitialOrWaiting(() => <Loading />)
    .onFailure((error) => <ErrorDisplay message={String(error)} />)
    .onSuccess((response) => <ul>...</ul>)
    .render()
}
```

## 5. Consuming Mutations - useAtom with Promise Mode

Derive loading from `result.waiting`, NOT `useState`.

```typescript
const [result, mutate] = useAtom(createUserMutation, { mode: "promise" })
const isLoading = result.waiting
```

## 6. useAtomSet for Fire-and-Forget Mutations

```typescript
const setCreate = useAtomSet(createMutation, { mode: "promise" })
```

## 7. Cache Invalidation - useAtomRefresh

```typescript
const refreshUsers = useAtomRefresh(usersAtom)
const handleCreate = async () => {
  await mutate({ payload })
  refreshUsers()
}
```

## 8. Derived/Computed Atoms - Atom.make

```typescript
export const dashboardAtom = (appId: ApplicationId) => {
  const usersAtom = chartDataAtom(appId, { metric: "users" })
  return Atom.make((get) => {
    const combined = Result.all({ users: get(usersAtom) })
    return Result.map(combined, ({ users }) => ({ totalUsers: users.total }))
  })
}
```

## 9. Dialog Pattern

Dialogs own their mutation hooks internally. Parent passes data props and callbacks.

## What to Flag

- **Critical**: Raw `fetch` to own Effect backends without typesafe client
- **Critical**: `useState` + `useEffect` + `fetch` for data fetching
- **Critical**: `useState` for loading state when atom mutation available
- **Warning**: Manual if/else for result states instead of `Result.builder()`
- **Warning**: Missing `useAtomRefresh` after mutations
- **Info**: Recommend Effect-Atom if component uses React Query/SWR
