# @strait/react

React hooks for [Strait](https://github.com/strait-dev/strait), the open source durable execution engine that you host
yourself. A page starts your jobs and workflows and follows their runs live, with the types of your app.

```bash
npm install @strait/react @strait/ts @tanstack/react-query
```

```tsx
import { createHooks } from "@strait/react";
import type { App } from "./app"; // only the type: a value import puts your jobs in the page

const { useTrigger } = createHooks<App>();

export const Welcome = ({ userId, email }: { readonly userId: string; readonly email: string }) => {
  const { trigger, run, error, isLoading } = useTrigger("send-welcome-email");
  return (
    <button disabled={isLoading} onClick={() => trigger({ userId, email })} type="button">
      {error?.message ?? run?.error?.message ?? run?.status ?? "Send"}
    </button>
  );
};
```

The hooks call a route of your own server, made with `createBrowserRoute()` of `@strait/ts/browser-route`. That route
holds the API key and decides what each user may start and read. An API key never goes in a page.

- Guide: [Runs in a React page](https://github.com/strait-dev/strait-ts/blob/main/docs/react.md)
- SDK: [`@strait/ts`](https://github.com/strait-dev/strait-ts)
- Changes: [CHANGELOG.md](https://github.com/strait-dev/strait-ts/blob/main/packages/react/CHANGELOG.md)
