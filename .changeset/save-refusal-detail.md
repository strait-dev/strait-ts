---
"@strait/ts": patch
---

A save that Strait refuses now says what Strait said: the run ends with its message, the field it names, its
details and the request id after the code, for example
`Strait refused the save: bad_request (has exactly one of ms, until, event and invoke; field steps[0].wait; request req_7)`.
Before, it said only the code.
