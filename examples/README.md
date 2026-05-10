# Examples

Six minimal demos showing the two execution modes Strait supports in 0.3.0.

| Example | Mode | Notes |
| -- | -- | -- |
| `serve-vercel/` | `serve()` | Next.js app router, `app/api/strait/route.ts` |
| `serve-cloudflare/` | `serve()` | Workers `fetch(req, env, ctx)` handler |
| `serve-lambda/` | `serve()` | AWS Lambda Node runtime |
| `serve-netlify/` | `serve()` | Netlify Functions |
| `serve-express/` | `serve()` | Express middleware |
| `worker-k8s/` | `worker()` | Long-lived gRPC stream, runs in Kubernetes |

Each demo defines the same trivial `sync-inventory` job so the comparison is apples-to-apples. Replace the placeholder secrets / endpoints before running.
