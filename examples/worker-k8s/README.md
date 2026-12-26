# worker-k8s

## Description

`index.ts` runs a `createWorker` process of `@strait/ts/worker`. It holds one gRPC stream to the Strait worker gateway, so
it needs no public URL. `Dockerfile` and `deployment.yaml` run it on Kubernetes.

## Prerequisites

- Bun 1.3 or later, Docker, a container registry and `kubectl`
- `STRAIT_API_KEY`: a key with the `workers:connect` scope
- `STRAIT_WORKER_ADDR`: the worker gateway, `localhost:50051` for a local server
- `STRAIT_API_URL`: the URL of your Strait server

## Run locally

From the root of this repository:

```bash
bun install
STRAIT_API_URL=http://localhost:8080 STRAIT_WORKER_ADDR=localhost:50051 STRAIT_API_KEY=... \
  bun run examples/worker-k8s/index.ts
```

## Deploy

The image needs its own project, since the files here have no `package.json` and `index.ts` imports `../_shared`. Copy
`index.ts`, `Dockerfile`, `deployment.yaml` and `_shared/sync-inventory.ts` into one folder, change the import to
`./sync-inventory`, and run there:

```bash
bun add @strait/ts zod @bufbuild/protobuf @connectrpc/connect @connectrpc/connect-node
docker build -t ghcr.io/your-org/billing-worker:latest .
docker push ghcr.io/your-org/billing-worker:latest
kubectl create secret generic strait --from-literal=api-key=$STRAIT_API_KEY
kubectl apply -f deployment.yaml
```

Before you apply it, set the image and `STRAIT_WORKER_ADDR` in `deployment.yaml`, and add `STRAIT_API_URL`. If you
registered the job with a signing secret, add `STRAIT_SIGNING_SECRET` with the same value.

On `SIGTERM`, sent by rollouts and `kubectl delete`, the worker takes no new calls, lets the running ones finish and
exits with 0. It reconnects by itself when the stream drops.

## Trigger a run

[Register the job](../README.md#register-the-job) once, then:

```bash
# $JOB_ID is the id (job_...) of sync-inventory, from client.jobs.list().
curl -X POST "$STRAIT_API_URL/v2/jobs/$JOB_ID/trigger" \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"payload":{"sku":"abc-123"}}'
```

## Observe

```bash
kubectl logs deployment/billing-worker -f
```

To read the run itself, see [Observe a run](../README.md#observe-a-run).
