---
"@strait/ts": minor
"@strait/react": minor
---

Streams that connect again, and errors that say why.

`@strait/ts`:

- `client.subscribe(runId)` goes on after a dropped connection. The pause before each new try grows from 0.5 to 30 seconds and starts again after a message, and `Retry-After` is honoured. After each reopen the run is read, so a status that changed meanwhile still arrives. It fails after 10 tries in a row, and at once for 401, 403 or 404.
- An error of the network says why in plain words (refused, host not found, certificate, timeout) with the host, and keeps the error of the runtime as `cause`.
- The stack of an error of the client starts at your line, not inside the SDK, and `console.error` prints the stack and the cause.
- `timeoutMs` covers the body of an answer too: a body that stalls ends with `strait.timeout`.
- Ids are checked before they go into a path: a wrong one is `strait.invalid_input` with the name of the field.

`@strait/react`:

- The stream hooks read every form of a server-sent event: data over several lines, CRLF lines, and `data:` without a space.
- A stream that the server ended is opened again, and shows `closed` when the run has ended. 401, 403 and 404 are not tried again.
- An `onMessage` that throws gets each message once. The error is printed and the stream goes on.
