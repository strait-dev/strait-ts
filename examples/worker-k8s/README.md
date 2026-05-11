# worker-k8s

## Description

`worker()` execution mode — a long-lived `createWorker` process holding
a gRPC bidi-stream to the Strait control plane, dispatching tasks
through `@strait/ts/worker`. Packaged as a Docker image and deployed as
a Kubernetes Deployment.

## Prerequisites

- Docker + a container registry (`ghcr.io`, ECR, Artifact Registry, …)
- `kubectl` configured against your target cluster
- `STRAIT_API_KEY` available as a Kubernetes secret

## Run locally

```bash
bun install @strait/ts
STRAIT_API_KEY=... bun run index.ts
```

## Deploy

```bash
docker build -t ghcr.io/your-org/billing-worker:latest .
docker push ghcr.io/your-org/billing-worker:latest
kubectl create secret generic strait --from-literal=api-key=$STRAIT_API_KEY
kubectl apply -f deployment.yaml
```

The worker registers itself, sends heartbeats, and reconnects with
backoff on disconnect. Send `SIGTERM` (the default for `kubectl delete`)
to trigger a graceful drain.

## Trigger a run

```bash
curl -X POST https://api.strait.dev/v1/jobs/sync-inventory/trigger \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"sku":"abc-123"}'
```

## Observe

```bash
kubectl logs deployment/billing-worker -f
```

The Strait dashboard shows the worker registration, slot usage, and per
run duration + result.
