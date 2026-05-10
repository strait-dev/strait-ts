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

Maintainers only:

1. Merge the open "Version Packages" PR opened by the changesets bot.
   That PR aggregates pending changesets, bumps `package.json` /
   `packages/*/package.json`, regenerates `CHANGELOG.md`, and deletes
   the consumed changeset files.
2. The merge commit triggers `.github/workflows/release.yml`, which
   runs `bun run build` and `bunx changeset publish`. Tags are pushed
   to GitHub.
3. Verify the published version on npm:
   ```bash
   npm view @strait/ts version
   ```
4. Smoke-test in a fresh project:
   ```bash
   mkdir /tmp/strait-smoke && cd /tmp/strait-smoke
   bun init -y && bun add @strait/ts@latest
   node -e "import('@strait/ts').then(m => console.log(Object.keys(m).length))"
   ```
   Should print a positive integer (top-level exports).

## Versioning policy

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
dist/      compiled ESM + CJS + .d.ts
src/       sources for sourcemap follow-through and `bun:` exports
schemas/   reference JSON Schemas for documentation tooling
LICENSE
README.md
```

Tests, examples, packages, bench, docs/api, and `_generated/` source
control artefacts are excluded.

## Pre-publish verification

`prepublishOnly` runs `bun run build` automatically. Before tagging:

```bash
bun run typecheck
bun run lint
bun test
bun run build
node dist/index.js          # raw Node ESM resolution
bun pack --dry-run          # confirm tarball contents
cd packages/react && bun test
```

Manual smokes at minimum once per release:

- `bun run examples/serve-vercel` (or curl the local handler) → 200.
- `bun run examples/worker-k8s` → registers, receives an assignment, completes.
- `bunx create-strait@local <tmpdir>` from the freshly-built scaffolder.
