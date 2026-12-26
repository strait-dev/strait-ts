# One set of names for every SDK

TypeScript is the only SDK today, and its names are chosen for SDKs in Go, Python, Ruby and Rust too. Every SDK shares
the words of `contracts/protocol/sdk/GLOSSARY.md`, the order of arguments, the behavior and the error codes, and differs
only in case: `wait_for_event` is `waitForEvent` here and
`WaitForEvent` in Go. The alternative was to let each SDK pick the names its community likes. We gave that up, so that one
page of docs, one support answer and one coding agent work for all of them.

A name must therefore be legal and safe in all five languages, which is why some look longer than TypeScript needs:
`continueAsNew`, because `continue` is a keyword in Python and Rust, and `sendEvent`, because `send` belongs to every
object in Ruby. The conformance suite of the server is how an SDK proves that it behaves the same.
