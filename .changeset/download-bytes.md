---
"@strait/ts": minor
---

`client.runs.downloadPayload`, `client.runs.downloadResult` and `client.sdk.readValue` give the stored bytes as a `Uint8Array`. Before, they were typed as a string and failed with `strait.decode` for almost every value. Read JSON with `JSON.parse(new TextDecoder().decode(bytes))`. When the server sends the hash of a value, the bytes are checked with it.
