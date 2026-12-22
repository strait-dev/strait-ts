import { describe, expect, test } from "bun:test";
import { inspect } from "node:util";
import { cutSecrets, cutValues } from "../../src/log/secrets";

const SECRET = 'pa/ss+w"ord-91f3 é~7c2e_tail';
const cut = (text: string, ...secrets: readonly string[]) =>
  cutSecrets(text, secrets.length === 0 ? [SECRET] : secrets);
const lines = (text: string, width: number, by = "\n") =>
  text.match(new RegExp(`[\\s\\S]{1,${width}}`, "gu"))?.join(by) ?? text;
const base64 = (text: string) => Buffer.from(text).toString("base64");

describe("a known secret is cut out, however it is written", () => {
  const forms: Readonly<Record<string, string>> = {
    "as it is": SECRET,
    "in a URL": encodeURIComponent(SECRET),
    "in a form body": new URLSearchParams({ s: SECRET }).toString().slice(2),
    "in a URL twice": encodeURIComponent(encodeURIComponent(SECRET)),
    "in JSON": JSON.stringify(SECRET).slice(1, -1),
    "in JSON inside JSON": JSON.stringify(JSON.stringify(SECRET)).slice(3, -3),
    "in JSON with every character escaped": [...SECRET]
      .map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
      .join(""),
    "in base64": base64(SECRET),
    "in base64 after one byte": base64(`:${SECRET}`),
    "in base64 between a user and a line break": base64(`user:${SECRET}\n`),
    "in base64url": Buffer.from(SECRET).toString("base64url"),
    "in hex": Buffer.from(SECRET).toString("hex"),
    "in upper case hex": Buffer.from(SECRET).toString("hex").toUpperCase(),
    "cut in lines": lines(SECRET, 5),
    "cut in lines with an indent": lines(SECRET, 5, "\n    "),
    "cut in lines that are written out": lines(SECRET, 5, "\\n"),
    "in base64 cut in lines": lines(base64(SECRET), 12),
    "in base64 inside a URL": encodeURIComponent(base64(SECRET)),
  };
  for (const [how, written] of Object.entries(forms)) {
    test(how, () => {
      const text = cut(`before <${written}> after`);
      expect(text).toContain("[secret]");
      expect(text).toStartWith("before <");
      expect(text).toEndWith("> after");
      // At most the few characters of base64 that the secret shares with its neighbors are left.
      expect(text.length).toBeLessThan("before <[secret]> after".length + 13);
    });
  }

  test("as Node prints a long string in lines", () => {
    const long = `${"x".repeat(60)}\n${SECRET.slice(0, 14)}\n${SECRET.slice(14)}`;
    expect(cut(inspect({ long }))).toContain("[secret]");
  });

  test("each time it is there, and next to another one", () => {
    expect(cut("aaaa1111bbbb2222aaaa1111", "aaaa1111", "bbbb2222")).toBe(
      "[secret][secret][secret]"
    );
  });

  test("one that is a part of another", () => {
    expect(cut("key-12345678-long", "12345678", "key-12345678-long")).toBe(
      "[secret]"
    );
  });
});

describe("what stays", () => {
  test("a text without a secret, byte for byte", () => {
    const text = 'a %41 \\n "b"\n  \u{1f600} https://x.test/?a=%20';
    expect(cut(text)).toBe(text);
  });

  test("a text when the secret is too short to tell from a word", () => {
    expect(cut("an abc of it", "abc", "", "  ")).toBe("an abc of it");
  });

  test("a short secret is cut as it is, and not across words", () => {
    expect(cut("pin 4821, and 48 21", "4821")).toBe("pin [secret], and 48 21");
  });
});

describe("the shape of a secret nobody told the SDK of", () => {
  const shapes = {
    "API key": "strait_live_0123456789abcdef",
    "signing secret": "whsec_0123456789abcdef",
    "bearer token": "abc.def-0123456789",
    "JSON web token": "eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl",
  };
  for (const [name, value] of Object.entries(shapes)) {
    test(name, () => {
      const lead = name === "bearer token" ? "Bearer " : "";
      expect(cutSecrets(`got ${lead}${value}.`, [])).not.toContain(
        value.slice(-8)
      );
    });
  }
  test("the password in a URL", () => {
    expect(cutSecrets("postgres://app:hunter2@db/x", [])).toBe(
      "postgres://app:[secret]@db/x"
    );
  });
});

describe("a limit", () => {
  test("cuts the secrets first, so no part of one is left at the end", () => {
    for (let limit = 0; limit < 40; limit += 1) {
      const text = cutSecrets(`0123456789${SECRET}`, [SECRET], limit);
      expect(text).not.toContain(SECRET.slice(0, 3));
    }
  });
  test("says that the text goes on", () => {
    expect(cutSecrets("abcdef", [], 3)).toBe("abc...[truncated]");
  });
  test("a text of many megabytes takes little time", () => {
    const before = performance.now();
    cutSecrets("%41\\u0041 ".repeat(1_000_000), [SECRET], 8192);
    expect(performance.now() - before).toBeLessThan(1000);
  });
});

describe("the values of an input", () => {
  const input = {
    name: "Ada Lovelace",
    id: 4_242_424_242,
    short: "abc",
    deep: [{ note: 'say "hi" to all' }],
  };
  const cutInput = (text: string) => cutValues(text, input, "[input]");
  test("strings and long numbers, also in JSON and in a URL", () => {
    expect(cutInput("no Ada Lovelace")).toBe("no [input]");
    expect(cutInput("no 4242424242")).toBe("no [input]");
    expect(cutInput('{"note":"say \\"hi\\" to all"}')).toBe(
      '{"note":"[input]"}'
    );
    expect(cutInput("?q=Ada%20Lovelace")).toBe("?q=[input]");
  });
  test("a word of fewer than 8 characters stays", () => {
    expect(cutInput("abc is short")).toBe("abc is short");
  });
  test("the start of a long value, as an error quotes it", () => {
    const long = "z9".repeat(100);
    expect(cutValues(`at ${long.slice(0, 50)}...`, long, "[input]")).toBe(
      "at [input]..."
    );
  });
  test("a value that holds itself does not hang", () => {
    const loop: { self?: unknown; text: string } = { text: "12345678" };
    loop.self = loop;
    expect(cutValues("12345678", loop, "[input]")).toBe("[input]");
  }, 1000);
});
