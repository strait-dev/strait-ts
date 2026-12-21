import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ProtoEntry } from "../scripts/check-proto-sync";
import {
  checkEntry,
  findUpstreamArg,
  sha256,
  stripPreamble,
} from "../scripts/check-proto-sync";

const SAMPLE_BODY = `syntax = "proto3";

package worker.v1;

message Hello {
  string name = 1;
}
`;

const PREAMBLE = `// Vendored from strait-dev/strait@abc123
// DO NOT EDIT — re-vendor via bun run check:proto
// Last sync: 2026-05-10
`;

const VENDORED = PREAMBLE + SAMPLE_BODY;
const BODY_HASH = sha256(SAMPLE_BODY);

const writeFixture = async (
  protoRoot: string,
  relPath: string,
  contents: string
): Promise<void> => {
  const fullPath = join(protoRoot, relPath);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, contents, "utf8");
};

describe("sha256", () => {
  it("returns stable hex digest", () => {
    expect(sha256("hello")).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
    );
  });

  it("differs for differing inputs", () => {
    expect(sha256("a")).not.toBe(sha256("b"));
  });
});

describe("stripPreamble", () => {
  it("drops the requested number of leading lines", () => {
    const input = "a\nb\nc\nd";
    expect(stripPreamble(input, 2)).toBe("c\nd");
  });

  it("returns empty when preambleLines exceeds line count", () => {
    expect(stripPreamble("only\n", 5)).toBe("");
  });

  it("preserves trailing newline structure", () => {
    expect(stripPreamble(VENDORED, 3)).toBe(SAMPLE_BODY);
  });
});

describe("findUpstreamArg", () => {
  it("returns undefined when --upstream is absent", () => {
    expect(findUpstreamArg(["bun", "script.ts"])).toBeUndefined();
  });

  it("returns the value following --upstream", () => {
    expect(
      findUpstreamArg(["bun", "script.ts", "--upstream", "/path/to/repo"])
    ).toBe("/path/to/repo");
  });

  it("returns undefined when --upstream is the last token", () => {
    expect(findUpstreamArg(["bun", "script.ts", "--upstream"])).toBeUndefined();
  });
});

describe("checkEntry", () => {
  const baseEntry: ProtoEntry = {
    path: "worker/v1/worker.proto",
    upstreamRepo: "strait-dev/strait",
    upstreamPath: "apps/strait/proto/worker/v1/worker.proto",
    upstreamCommit: "abc123",
    vendoredPreambleLines: 3,
    bodySha256: BODY_HASH,
  };

  it("returns no errors when hash matches and no upstream is given", async () => {
    const root = await mkdtemp(join(tmpdir(), "proto-sync-"));
    await writeFixture(root, baseEntry.path, VENDORED);

    const errors = await checkEntry(baseEntry, undefined, root);
    expect(errors).toEqual([]);
  });

  it("reports drift when body hash does not match pinned value", async () => {
    const root = await mkdtemp(join(tmpdir(), "proto-sync-"));
    const tampered = `${PREAMBLE}// drifted line\n${SAMPLE_BODY}`;
    await writeFixture(root, baseEntry.path, tampered);

    const errors = await checkEntry(baseEntry, undefined, root);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("body hash drift");
    expect(errors[0]).toContain(baseEntry.path);
  });

  it("returns a single missing-file error when vendored file is absent", async () => {
    const root = await mkdtemp(join(tmpdir(), "proto-sync-"));

    const errors = await checkEntry(baseEntry, undefined, root);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("missing vendored file");
  });

  it("matches against an upstream checkout when given and contents agree", async () => {
    const root = await mkdtemp(join(tmpdir(), "proto-sync-"));
    const upstreamRoot = await mkdtemp(join(tmpdir(), "proto-sync-upstream-"));

    await writeFixture(root, baseEntry.path, VENDORED);
    await writeFixture(upstreamRoot, baseEntry.upstreamPath, SAMPLE_BODY);

    const errors = await checkEntry(baseEntry, upstreamRoot, root);
    expect(errors).toEqual([]);
  });

  it("reports upstream drift when upstream contents diverge from the pinned body", async () => {
    const root = await mkdtemp(join(tmpdir(), "proto-sync-"));
    const upstreamRoot = await mkdtemp(join(tmpdir(), "proto-sync-upstream-"));
    const upstreamDrifted = `${SAMPLE_BODY}// added upstream\n`;

    await writeFixture(root, baseEntry.path, VENDORED);
    await writeFixture(upstreamRoot, baseEntry.upstreamPath, upstreamDrifted);

    const errors = await checkEntry(baseEntry, upstreamRoot, root);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("upstream content drift detected");
  });

  it("reports a missing upstream file when --upstream points at a checkout without the file", async () => {
    const root = await mkdtemp(join(tmpdir(), "proto-sync-"));
    const upstreamRoot = await mkdtemp(join(tmpdir(), "proto-sync-upstream-"));

    await writeFixture(root, baseEntry.path, VENDORED);

    const errors = await checkEntry(baseEntry, upstreamRoot, root);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("upstream file not found");
  });
});
