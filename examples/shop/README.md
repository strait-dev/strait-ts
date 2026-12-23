# Shop: one app, two packages

An example app on `@strait/ts` and `@strait/react` that uses every path a declared type can take: jobs, workflows,
steps, child runs, events, declared errors, typed tools, tests, the REST client and React. No file has a cast.

| Package | What it is |
| -- | -- |
| `jobs/` (`@shop/jobs`) | The jobs, workflows and tools, with the handler and the worker that run them, and their tests |
| `web/` (`@shop/web`) | Another package that imports the types of `@shop/jobs`: server code with the client, the browser route, and React with typed hooks |

A comment `//=> [id] value: Type` says the exact type of a value. `bun run check:types` compiles the app against
the packed SDK and compares each of them; see [`type-tests/README.md`](../../type-tests/README.md).
