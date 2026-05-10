# worker-k8s

A long-lived `createWorker` running in Kubernetes.

```bash
docker build -t ghcr.io/your-org/billing-worker:latest .
docker push ghcr.io/your-org/billing-worker:latest
kubectl create secret generic strait --from-literal=api-key=$STRAIT_API_KEY
kubectl apply -f deployment.yaml
```

`openWorkerStream` is a stub — wire it to your gRPC transport of choice (`@connectrpc/connect-node` or `@grpc/grpc-js`). The vendored `proto/worker/v1/worker.proto` in this repo lets you regenerate native protobuf-es message classes via `bun run generate:proto` if you want them. Otherwise, the SDK's hand-typed wire types are enough.
