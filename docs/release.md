# Release process

`@strait/ts` uses [Changesets](https://github.com/changesets/changesets)
for the notes of each change. A release is published to npm by hand.

## Authoring a changeset

Every PR that changes shipped behaviour adds a changeset in
`.changeset/`:

```bash
bunx changeset
```

Pick `patch` / `minor` / `major` per [SemVer](https://semver.org/) and
write a short summary for users (one paragraph at most: it is the
changelog entry, not a debrief). Commit the new `.changeset/*.md` file
alongside the change.

## Cutting a release

Maintainers only. Publishing cannot be undone: get the owner's yes first.

A release is published by hand, from the tarball that was tested. It goes to the `next` tag first, and moves to
`latest` after npm serves it and it installs.

1. On a branch, consume the changesets by hand. The Changesets CLI cannot version the root package of a Bun
   workspace, so set `version` in the `package.json` of each package that changed (the root and `packages/*`), add a
   section for the version to its `CHANGELOG.md` from the changesets' text, delete the consumed changesets, and add the
   release's row to `compatibility.json` (`bun run check:compat --write`). If the server contracts changed, move the pin
   here too ([`contracts.md`](./contracts.md#pinned-server-contracts)). Merge that as `chore(release): <version>`.

   A patch release raises only the packages that changed, so `@strait/ts` and `@strait/react` need not have the same
   version.
2. From a clean `main`, build and check:
   ```bash
   bun install --frozen-lockfile && bun run check && bun run build
   STRAIT_TEST_BUILD=1 bun test test/pack.test.ts test/build-output.test.ts
   ```
3. Pack each package that changed, the SDK first, and publish the tarball under `next`:
   ```bash
   bun pm pack                                              # strait-ts-<version>.tgz
   npm publish strait-ts-<version>.tgz --tag next --access public
   ```
   For `packages/react` and `packages/create-strait`, run `bun run build` and then the same two commands in that folder.
   Publishing a tarball does not run `prepublishOnly`, so the build comes first. `prepack` drops the `bun` export
   conditions of the SDK, which point at `src/`, and `postpack` puts them back.

   `create-strait` goes last: its templates ask for `"@strait/ts": "^0.8.0"`, which must be on npm by then. A test
   fails when that range does not fit the version of the SDK: then change it in `packages/create-strait/templates`.
4. Wait until npm serves the file, which can take 3 to 10 minutes. Then compare its sha256 with that of your tarball:
   ```bash
   shasum -a 256 strait-ts-<version>.tgz
   curl -sL "$(npm view @strait/ts@<version> dist.tarball)" | shasum -a 256
   ```
5. Try a fresh install on Node, Bun and Deno, in an empty folder:
   ```bash
   npm install @strait/ts@<version> && node -e "import('@strait/ts').then(m => console.log(Object.keys(m).length))"
   bun add @strait/ts@<version> && bun -e "import('@strait/ts').then(m => console.log(Object.keys(m).length))"
   deno eval "import('npm:@strait/ts@<version>').then(m => console.log(Object.keys(m).length))"
   ```
6. Move the default:
   ```bash
   npm dist-tag add @strait/ts@<version> latest
   ```
7. Do steps 4 to 6 for each package that you published. Then tag the release commit `v<version>` and push the tag.

`.github/workflows/release.yml` runs on a pushed `v*` tag. It runs lint, typecheck, tests and the build, and then
`npm publish --access public --provenance` for the root package only, straight to `latest`. After a publish by hand the
version is on npm already, so that last step cannot succeed. GitHub does not start the workflow when the message of the
tagged commit has `[skip ci]`.

When a release changes the server it needs, deprecate the versions that no longer work, for example:

```bash
npm deprecate @strait/ts@"<0.7.0" "Needs Strait 1. For Strait 2.0 or later use 0.7.0 or later."
```

## Versioning policy

While the version starts with 0, a breaking change raises the minor version, and fixes and small additions raise the
patch version. From 1.0 on:

- **Major (X.0.0)**: breaking changes to public types, `createClient` options, the authoring surface, or the shape of
  the worker and `serve` handlers. The changeset has a migration note.
- **Minor (x.Y.0)**: new surface (an adapter, a helper, an optional option), or a contract regen that adds operations
  or domains.
- **Patch (x.y.Z)**: bug fixes, type tightening that does not break consumers, and doc changes that ship in the tarball.

## What gets published

`files` in `package.json` controls the tarball:

```
dist/           compiled ESM + .d.ts
schemas/        reference JSON Schemas for documentation tooling
docs/*.md       the guides
AGENTS.md       the guide for coding agents
llms.txt        a link to each guide
skills/         the skill for coding agents: it points at AGENTS.md
lint/           the rules of Biome, named by biome-manifest.json
llms-full.txt   llms.txt, AGENTS.md and the guides in one file (made by `bun run build`)
LICENSE
README.md
```

`src/`, tests, examples, packages and bench are excluded.

## Pre-publish verification

Before step 3, also run:

```bash
node dist/index.js          # raw Node ESM resolution
bun pm pack --dry-run       # confirm the tarball contents
```

Manual smokes at minimum once per release:

- [`examples/serve-bun`](https://github.com/strait-dev/strait-ts/tree/main/examples/serve-bun) answers a signed call
  with 200.
- [`examples/worker-k8s`](https://github.com/strait-dev/strait-ts/tree/main/examples/worker-k8s) connects to a local
  Strait, gets a call and completes it.
- `bun run test:templates` before the release, and `npm create strait@latest` with each package manager after it.
