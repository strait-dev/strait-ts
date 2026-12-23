# worker-k8s

## Description

Worker execution mode: a long-lived `createWorker` process holding one gRPC
stream to the Strait worker gateway and running calls through
`@strait/ts/worker`. Packaged as a Docker image and deployed as
a Kubernetes Deployment.

## Prerequisites

- Docker + a container registry (`ghcr.io`, ECR, Artifact Registry, …)
- `kubectl` configured against your target cluster
- `STRAIT_API_KEY` available as a Kubernetes secret, and the gateway address in
  `STRAIT_WORKER_ADDR`

## Run locally

```bash
bun install @strait/ts
STRAIT_API_KEY=... STRAIT_WORKER_ADDR=localhost:9090 bun run index.ts
```

## Deploy

```bash
docker build -t ghcr.io/your-org/billing-worker:latest .
docker push ghcr.io/your-org/billing-worker:latest
kubectl create secret generic strait --from-literal=api-key=$STRAIT_API_KEY
kubectl apply -f deployment.yaml
```

The worker registers itself, sends heartbeats, and reconnects with backoff when
the stream drops. `SIGTERM` (sent by `kubectl delete` and rollouts) starts a
drain by `worker.run()`: no new calls, running calls finish, then the process
exits with 0.

## Trigger a run

```bash
# $JOB_ID is the job's id (job_...), from the dashboard or `client.jobs.list()`.
curl -X POST "https://api.strait.dev/v2/jobs/$JOB_ID/trigger" \
  -H "Authorization: Bearer $STRAIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"payload":{"sku":"abc-123"}}'
```

## Observe

```bash
kubectl logs deployment/billing-worker -f
```

The Strait dashboard shows the worker registration, slot usage, and per
run duration and result.
