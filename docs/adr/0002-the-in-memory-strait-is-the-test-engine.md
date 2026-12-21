# The in-memory Strait is the test engine

Every port of the SDK has a production adapter and an in-memory adapter, and the in-memory Strait built from them is what
customers get as the test engine in `@strait/ts/testing`, not a helper on the side. The engine runs the same core as
production, so it follows the server's rules, and the server's vectors run through it. Each port has one contract test suite
that runs against every adapter, so "the in-memory Strait behaves like the wire" is a test, not a hope.
