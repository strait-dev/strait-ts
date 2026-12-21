import { describe, expect, test } from "bun:test";

import {
  assertHttpsUrl,
  assertSafePath,
  parseSafeUrl,
} from "../src/internal/url/validate";

const NOTIFY_URL_RE = /notifyUrl/u;

describe("parseSafeUrl", () => {
  test.each([
    ["https://api.strait.dev", true],
    ["https://api.strait.dev/v1/jobs", true],
    ["https://localhost:8443", true],
    ["http://localhost", true],
    ["http://localhost:3000/api", true],
    ["http://127.0.0.1:8080", true],
    ["http://[::1]:3000", true],
  ])("accepts %s", (input, _ok) => {
    const r = parseSafeUrl(input);
    expect(r.ok).toBe(true);
  });

  test.each([
    "http://api.strait.dev",
    "http://example.com",
    "file:///etc/passwd",
    "ftp://files.example.com",
    "javascript:alert(1)",
    "data:text/plain,hello",
    "not-a-url",
    "",
  ])("rejects %s", (input) => {
    const r = parseSafeUrl(input);
    expect(r.ok).toBe(false);
  });
});

describe("assertHttpsUrl", () => {
  test("does not throw for an https URL", () => {
    expect(() =>
      assertHttpsUrl("https://api.strait.dev", "baseUrl")
    ).not.toThrow();
  });

  test("does not throw for an http://localhost URL", () => {
    expect(() =>
      assertHttpsUrl("http://localhost:3000", "baseUrl")
    ).not.toThrow();
  });

  test("throws and names the field for plain http://", () => {
    expect(() =>
      assertHttpsUrl("http://evil.example.com", "notifyUrl")
    ).toThrow(NOTIFY_URL_RE);
  });

  test("throws for file:// URLs", () => {
    expect(() => assertHttpsUrl("file:///etc/passwd", "endpointUrl")).toThrow();
  });

  test("throws for malformed URLs", () => {
    expect(() => assertHttpsUrl("ftp://oops", "baseUrl")).toThrow();
  });
});

describe("assertSafePath", () => {
  test("accepts standard paths", () => {
    expect(() => assertSafePath("/v1/jobs")).not.toThrow();
    expect(() => assertSafePath("/")).not.toThrow();
    expect(() => assertSafePath("/runs/abc-123")).not.toThrow();
  });

  test("rejects empty path", () => {
    expect(() => assertSafePath("")).toThrow();
  });

  test("rejects paths that don't start with /", () => {
    expect(() => assertSafePath("v1/jobs")).toThrow();
    expect(() => assertSafePath("https://evil.com/")).toThrow();
  });

  test("rejects protocol-relative // paths", () => {
    expect(() => assertSafePath("//evil.com/path")).toThrow();
    expect(() => assertSafePath("//foo")).toThrow();
  });
});
