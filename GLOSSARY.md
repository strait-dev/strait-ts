# Strait SDK for TypeScript

The words that only this SDK has. The words that every Strait SDK shares are in
[`contracts/protocol/sdk/GLOSSARY.md`](./contracts/protocol/sdk/GLOSSARY.md), a copy of the server's file: change them there.

## Only in TypeScript

**Promise API**:
The SDK as plain async functions, from `@strait/ts`, with no Effect types.
_Avoid_: Async flavor, default API

**Effect API**:
The same SDK as Effect values, from `@strait/ts/effect`.
_Avoid_: Effect flavor, advanced API

**Lint rules**:
The rules for ESLint and Biome that find workflow code that would break on a later call: a clock or a random value outside
a step, and a step nobody awaits.
_Avoid_: Linter, plugin (alone)

**Skill**:
The file that tells a coding agent where the guide of the installed SDK is.
_Avoid_: Prompt, rules file
