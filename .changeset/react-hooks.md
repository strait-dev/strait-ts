---
"@strait/react": minor
---

Full React hooks package with TanStack Query v5 and SSE real-time updates.

### New features
- `StraitProvider` wrapping QueryClientProvider + StraitContext
- SSE hooks: `useRunStatus`, `useLLMStream`, `useWorkflowProgress`
- Data hooks: `useJobs`, `useRuns`, `useRun` (TanStack useQuery)
- Mutation hooks: `useTriggerJob`, `useCancelRun` (TanStack useMutation)
- Trigger hooks: `useRealtimeTrigger` (trigger + live SSE results)
- Utility hooks: `useStraitConnection`, `useSSE` primitive
- Fetch-based SSE transport with Authorization header support
- Exponential backoff with jitter on SSE reconnection
- Named event type support
- Granular `SSEConnectionState` (6 states)
