---
"@strait/ts": minor
---

- `client.export.runs`, `client.export.jobs`, `client.export.pipelines`, `client.usage.export` and `client.audit.exportEvents` give the text of a CSV or NDJSON export. Before, only a JSON export worked and the others failed with `strait.decode`.
- New REST calls of the server: the journal of a workflow run, the bytes of a value of a run, and the sync of an endpoint.
