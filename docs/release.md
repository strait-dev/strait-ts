# Release process

`@strait/ts` uses [Changesets](https://github.com/changesets/changesets)
for versioning + changelog generation, and publishes to npm via the
`release.yml` GitHub Actions workflow.

## Authoring a changeset

Every PR that changes shipped behaviour adds a changeset in
`.changeset/`:

```bash
bunx changeset
```

Pick `patch` / `minor` / `major` per [SemVer](https://semver.org/) and
write a short, user-facing summary (one paragraph max — this is the
changelog entry, not a debrief). Commit the new `.changeset/*.md` file
alongside the change.

## Cutting a release

Maintainers only. Publishing cannot be undone: get the owner's yes first.

1. On a branch, consume the changesets by hand. The Changesets CLI cannot version the root package of a Bun
   workspace, so set `version` in `package.json` (and in `packages/*/package.json` for each package whose
   changesets name it; `@strait/ts` and `@strait/react` move together), add a section for the version to each
   `CHANGELOG.md` from the changesets' text, delete the consumed changesets, and add the release's row to
   `compatibility.json` (`bun run check:compat --write`). Merge that as `chore(release): <version>`.
2. From a clean `main`, build and check: `bun install --frozen-lockfile && bun run check && bun run build`, then
   `STRAIT_TEST_BUILD=1 bun test test/pack.test.ts test/build-output.test.ts`.
3. Publish each package that changed, the SDK first:
   ```bash
   npm publish --access public                                  # @strait/ts
   (cd packages/react && npm publish --access public)           # @strait/react
   (cd packages/create-strait && npm publish --access public)   # create-strait
   ```
   `create-strait` goes last: its templates ask for `"@strait/ts": "^0.8.0"`, which must be on npm by then. A test
   fails when that range does not fit the version of the SDK: then change it in `packages/create-strait/templates`.
   `prepack` drops the `bun` export conditions, which point at `src/`, and `postpack` puts them back.
   `prepublishOnly` builds each package (`@strait/react` with its own `tsdown.config.ts`), so `dist/` is fresh.
4. Tag the release commit `v<version>` and push the tag. `release.yml` runs on a `v*` tag and publishes the root
   package only; skip it when step 3 already published.
5. Verify and smoke-test in a fresh project:
   ```bash
   npm view @strait/ts version
   mkdir /tmp/strait-smoke && cd /tmp/strait-smoke
   bun init -y && bun add @strait/ts@latest
   node -e "import('@strait/ts').then(m => console.log(Object.keys(m).length))"
   ```

When a release changes the server it needs, deprecate the versions that no longer work, for example:

```bash
npm deprecate @strait/ts@"<0.7.0" "Needs Strait 1. For Strait 2.0 or later use 0.7.0 or later."
```

## Versioning policy

While the version starts with 0, a breaking change raises the minor version.

- **Major (X.0.0)** — breaking changes to public types, `createClient`
  options, the authoring DSL surface, or the worker / serve handler
  shape. Always paired with a migration note in the changeset.
- **Minor (0.X.0)** — additive surface (new adapter, new helper, new
  optional option), or contract regen that adds operations / domains.
- **Patch (0.0.X)** — bug fixes, type tightening that does not break
  consumers, doc-only changes that ship to npm via the package
  description.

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

`prepublishOnly` runs `bun run build` automatically. Before tagging:

```bash
bun run check               # lint + typecheck (SDK and React) + all tests
bun run build
node dist/index.js          # raw Node ESM resolution
bun pack --dry-run          # confirm tarball contents
```

Manual smokes at minimum once per release:

- `bun run examples/serve-vercel` (or curl the local handler) → 200.
- `bun run examples/worker-k8s` → registers, receives an assignment, completes.
- `bun run test:templates` before the release, and `npm create strait@latest` with each package manager after it.
