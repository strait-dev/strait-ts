This project runs Strait jobs on a long-lived worker process (it runs in Kubernetes, not behind HTTP). It uses `@strait/ts` (already installed). Read its docs in node_modules/@strait/ts before you start.

- Add a job `transcode-video` with input `{ videoId: string }` that returns `{ videoId, done: true }`, exported as `transcodeVideo` from `src/jobs.ts`.
- In `src/main.ts`, start a Strait worker that runs it on the queue `media` with 4 slots. It reads its API key and the gateway address from the environment. On SIGTERM it drains (finishes the calls it has, takes no new ones) and then exits with code 0.
- Also export a function `makeWorker()` from `src/main.ts` that builds the worker without starting it. Importing `src/main.ts` must not start a worker; only running it (`bun src/main.ts`) does.

Make sure `bunx tsc --noEmit -p .` passes.
