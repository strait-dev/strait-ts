# One set of names for every SDK

Strait will have SDKs in TypeScript, Go, Python, Ruby and Rust. They share the words of
`contracts/protocol/sdk/GLOSSARY.md`, the order of arguments, the behavior and the error codes, and differ only in case: `wait_for_event` is `waitForEvent` here and
`WaitForEvent` in Go. The alternative was to let each SDK pick the names its community likes. We gave that up, so that one
page of docs, one support answer and one coding agent work for all of them.

A name must therefore be legal and safe in all five languages, which is why some look longer than TypeScript needs:
`continueAsNew`, because `continue` is a keyword in Python and Rust, and `sendEvent`, because `send` belongs to every
object in Ruby. The conformance suite of the server proves that the SDKs behave the same.
