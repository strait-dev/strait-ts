#!/usr/bin/env bun
/**
 * Verify vendored proto files haven't drifted from their pinned hash.
 *
 * Usage:
 *   bun run check:proto                     # fails on drift; for CI
 *   bun run check:proto --upstream <path>   # also compare against an
 *                                           # upstream checkout
 *
 * The pinned values live in proto/.proto-sync.json. Re-vendor by:
 *   1. Copying the upstream file into proto/.../<file>.
 *   2. Updating upstreamCommit + bodySha256 in proto/.proto-sync.json.
 *   3. Running this script to confirm green.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export type ProtoEntry = {
  path: string;
  upstreamRepo: string;
  upstreamPath: string;
  upstreamCommit: string;
  vendoredPreambleLines: number;
  bodySha256: string;
};

export type ProtoSync = {
  $comment?: string;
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

export const checkEntry = async (
  entry: ProtoEntry,
  upstreamRoot: string | undefined,
  protoRoot: string = PROTO_ROOT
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

  return errors;
};

const main = async (): Promise<void> => {
  const upstreamArg = findUpstreamArg(process.argv);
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

  const allErrors: string[] = [];
  for (const entry of config.files) {
    const errors = await checkEntry(entry, upstreamArg);
    allErrors.push(...errors);
  }

  if (allErrors.length > 0) {
    console.error("proto sync check failed:\n");
    for (const err of allErrors) {
      console.error(`  - ${err}\n`);
    }
    process.exit(1);
  }

  const summary = upstreamArg
    ? `proto sync ok: ${config.files.length} file(s) match pinned hash and upstream at ${upstreamArg}`
    : `proto sync ok: ${config.files.length} file(s) match pinned hash`;
  console.log(summary);
};

if (import.meta.main) {
  await main();
}
