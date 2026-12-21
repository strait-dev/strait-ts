---
"@strait/ts": patch
---

After the gateway asks a worker to wait (`retry_after_ms`, as with `quota_exceeded`), the worker waits that long plus
up to the reconnect jitter (25% by default), never less, so workers refused at once do not all connect again at once.
