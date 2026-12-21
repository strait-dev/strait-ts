#!/usr/bin/env bun
/**
 * Verify vendored proto files haven't drifted from their pinned hash.
 *
 * Usage:
 *   bun run check:proto                     # fails on drift; for CI
 *   bun run check:proto --upstream <path>   # also compare against a
 *                                           # local upstream checkout
 *   bun run check:proto --upstream-remote   # also compare against the
 *                                           # latest upstream on GitHub
 *                                           # (default branch); detects
 *                                           # when master moved ahead of
 *                                           # our pin. Override the ref
 *                                           # with --ref <branch|sha>.
 *
 * The local pin check (default) only catches local edits to the vendored
 * file. Run --upstream-remote periodically (not in deterministic CI) to
 * catch upstream drift, then re-vendor by:
 *   1. Copying the upstream file into proto/.../<file>.
 *   2. Updating upstreamCommit + bodySha256 in proto/.proto-sync.json.
 *   3. Running this script to confirm green.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type ProtoEntry = {
  path: string;
  upstreamRepo: string;
  upstreamPath: string;
  upstreamCommit: string;
  vendoredPreambleLines: number;
  bodySha256: string;
};

export type ProtoSync = {
  $comment?: string | undefined;
  files: ProtoEntry[];
};

const PROTO_ROOT = resolve(import.meta.dir, "..", "proto");

export const sha256 = (input: string): string =>
  createHash("sha256").update(input, "utf8").digest("hex");

export const stripPreamble = (
  contents: string,
  preambleLines: number
): string => {
  const lines = contents.split("\n");
  return lines.slice(preambleLines).join("\n");
};

export const findUpstreamArg = (
  argv: readonly string[]
): string | undefined => {
  const idx = argv.indexOf("--upstream");
  if (idx === -1) {
    return;
  }
  return argv[idx + 1];
};

export const findArg = (
  argv: readonly string[],
  flag: string
): string | undefined => {
  const idx = argv.indexOf(flag);
  if (idx === -1) {
    return;
  }
  return argv[idx + 1];
};

const GITHUB_TOKEN = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;

/**
 * Fetches a path from the GitHub API. The upstream repo is private, so
 * this needs auth: a `GITHUB_TOKEN`/`GH_TOKEN` env var (preferred for CI)
 * or, failing that, the locally authenticated `gh` CLI. Returns the raw
 * response body as text. Throws on failure so callers can report it.
 */
export const githubApi = async (apiPath: string): Promise<string> => {
  if (GITHUB_TOKEN) {
    const res = await fetch(`https://api.github.com/${apiPath}`, {
      headers: {
        accept: "application/vnd.github.raw+json",
        authorization: `Bearer ${GITHUB_TOKEN}`,
        "x-github-api-version": "2022-11-28",
      },
    });
    if (!res.ok) {
      throw new Error(`GitHub API ${apiPath} -> HTTP ${res.status}`);
    }
    return await res.text();
  }

  // Fall back to the gh CLI (token in keyring, common on dev machines).
  try {
    const { stdout } = await execFileAsync("gh", [
      "api",
      apiPath,
      "-H",
      "Accept: application/vnd.github.raw+json",
    ]);
    return stdout;
  } catch (error) {
    const stderr =
      error instanceof Error && "stderr" in error
        ? String((error as { stderr?: unknown }).stderr).trim()
        : "";
    throw new Error(
      `gh api ${apiPath} failed: ${stderr || "is the gh CLI installed and authenticated? or set GITHUB_TOKEN"}`,
      { cause: error }
    );
  }
};

/**
 * Resolves the default branch of a GitHub repo. Falls back to `main` when
 * the lookup fails (e.g. offline / unauthenticated).
 */
export const resolveDefaultBranch = async (repo: string): Promise<string> => {
  try {
    const body = JSON.parse(await githubApi(`repos/${repo}`)) as {
      default_branch?: string | undefined;
    };
    return body.default_branch ?? "main";
  } catch {
    return "main";
  }
};

/**
 * Fetches the upstream proto at `ref` via the GitHub contents API and
 * compares its hash against the vendored body. Returns drift/error
 * messages (empty on match). Network/auth failures surface as errors
 * rather than silent passes.
 */
export const checkUpstreamRemote = async (
  entry: ProtoEntry,
  ref: string,
  body: string
): Promise<readonly string[]> => {
  const apiPath = `repos/${entry.upstreamRepo}/contents/${entry.upstreamPath}?ref=${ref}`;
  let upstream: string;
  try {
    upstream = await githubApi(apiPath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [`${entry.path}: failed to fetch upstream: ${message}`];
  }

  if (sha256(upstream) !== sha256(body)) {
    return [
      `${entry.path}: upstream drift vs ${entry.upstreamRepo}@${ref}\n  the vendored copy no longer matches the latest upstream proto\n  re-vendor from ${entry.upstreamPath} and update proto/.proto-sync.json`,
    ];
  }
  return [];
};

export const checkEntry = async (
  entry: ProtoEntry,
  upstreamRoot: string | undefined,
  protoRoot: string = PROTO_ROOT,
  remoteRef?: string
): Promise<readonly string[]> => {
  const errors: string[] = [];
  const vendoredPath = resolve(protoRoot, entry.path);

  let vendored: string;
  try {
    vendored = await readFile(vendoredPath, "utf8");
  } catch {
    return [`missing vendored file: ${vendoredPath}`];
  }

  const body = stripPreamble(vendored, entry.vendoredPreambleLines);
  const actualHash = sha256(body);
  if (actualHash !== entry.bodySha256) {
    errors.push(
      `${entry.path}: body hash drift\n  expected ${entry.bodySha256}\n  actual   ${actualHash}\n  re-vendor or update bodySha256 in proto/.proto-sync.json`
    );
  }

  if (upstreamRoot) {
    const upstreamPath = resolve(upstreamRoot, entry.upstreamPath);
    let upstream: string;
    try {
      upstream = await readFile(upstreamPath, "utf8");
    } catch {
      errors.push(
        `${entry.path}: upstream file not found at ${upstreamPath}; clone ${entry.upstreamRepo} and pass its root via --upstream`
      );
      return errors;
    }

    const upstreamHash = sha256(upstream);
    const expectedUpstreamHash = sha256(body);
    if (upstreamHash !== expectedUpstreamHash) {
      errors.push(
        `${entry.path}: upstream content drift detected\n  upstream hash ${upstreamHash}\n  vendored body ${expectedUpstreamHash}\n  re-vendor from ${entry.upstreamRepo}@${entry.upstreamCommit}`
      );
    }
  }

  if (remoteRef) {
    errors.push(...(await checkUpstreamRemote(entry, remoteRef, body)));
  }

  return errors;
};

const main = async (): Promise<void> => {
  const upstreamArg = findUpstreamArg(process.argv);
  const wantsRemote = process.argv.includes("--upstream-remote");
  const refArg = findArg(process.argv, "--ref");
  const syncPath = resolve(PROTO_ROOT, ".proto-sync.json");

  let raw: string;
  try {
    raw = await readFile(syncPath, "utf8");
  } catch {
    console.error(`error: missing ${syncPath}`);
    process.exit(2);
  }

  const config: ProtoSync = JSON.parse(raw);
  if (!Array.isArray(config.files) || config.files.length === 0) {
    console.error("error: proto/.proto-sync.json has no entries");
    process.exit(2);
  }

  // Resolve the ref once for remote checks: explicit --ref wins, else the
  // upstream repo's default branch (so we catch drift from latest master).
  let remoteRef: string | undefined;
  if (wantsRemote) {
    remoteRef =
      refArg ??
      (await resolveDefaultBranch(config.files[0]?.upstreamRepo ?? ""));
    console.log(`checking against upstream ref: ${remoteRef}`);
  }

  const allErrors: string[] = [];
  for (const entry of config.files) {
    // biome-ignore lint/performance/noAwaitInLoops: sequential by design
    const errors = await checkEntry(entry, upstreamArg, PROTO_ROOT, remoteRef);
    allErrors.push(...errors);
  }

  if (allErrors.length > 0) {
    console.error("proto sync check failed:\n");
    for (const err of allErrors) {
      console.error(`  - ${err}\n`);
    }
    process.exit(1);
  }

  const suffix = [
    upstreamArg ? `local upstream at ${upstreamArg}` : "",
    remoteRef ? `remote upstream at ${remoteRef}` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  const summary = suffix
    ? `proto sync ok: ${config.files.length} file(s) match pinned hash and ${suffix}`
    : `proto sync ok: ${config.files.length} file(s) match pinned hash`;
  console.log(summary);
};

if (import.meta.main) {
  await main();
}
