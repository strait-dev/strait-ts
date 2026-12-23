---
"@strait/ts": patch
---

A declared error of a job is sent with the JSON side of its data, by the schema of the error, as a workflow does. Data with a `z.codec` or an Effect Schema that converts was sent as the code had it, so a caller could not read it back. Data that does not fit its schema makes the error undeclared, and the message says why.
