/**
 * The type gates of `bun run check:types` can fail: each test plants a fault and expects the gate to find it.
 */
import { describe, expect, test } from "bun:test";

import { judge, parseCases, readDiagnostics } from "../scripts/types/cases";
import { checkKnown } from "../scripts/types/known";
import { codeBlocks, escapes, looseTypes } from "../scripts/types/syntax";

const MISUSE = `  //! [a] TS2322
  take({ /*!*/n: "1" });
  //= twin
  take({ n: 1 });
`;
const EXACT = "const n = 1;\n//=> [n] n: 1";

const stateOf = (source: string, output: string) =>
  judge("a.ts", parseCases(source).cases, readDiagnostics(output)).verdicts[0]
    ?.state;

describe("a misuse", () => {
  test("holds with its code at its place", () => {
    expect(stateOf(MISUSE, "a.ts(2,15): error TS2322: no")).toBe("holds");
  });

  test("fails when the wrong code compiles", () => {
    expect(stateOf(MISUSE, "")).toBe("accepted");
  });

  test("fails with another code, another place or a second error", () => {
    expect(stateOf(MISUSE, "a.ts(2,15): error TS2304: no")).toBe("other-error");
    expect(stateOf(MISUSE, "a.ts(2,3): error TS2322: no")).toBe("other-error");
    expect(
      stateOf(
        MISUSE,
        "a.ts(2,15): error TS2322: no\na.ts(2,3): error TS2304: no"
      )
    ).toBe("other-error");
  });

  test("fails when its twin does not compile", () => {
    expect(
      stateOf(
        MISUSE,
        "a.ts(2,15): error TS2322: no\na.ts(4,10): error TS2322: no"
      )
    ).toBe("twin-refused");
  });

  test("needs a twin and a place", () => {
    expect(() => parseCases("//! [a] TS2322\ntake(/*!*/1);")).toThrow("twin");
    expect(() =>
      parseCases("//! [a] TS2322\ntake(1);\n//= twin\ntake(2);")
    ).toThrow("where its error is");
  });
});

describe("an exact type", () => {
  test("becomes a check that keeps the line, and leaves nothing at run time", () => {
    expect(parseCases(EXACT).code).toBe(
      "const n = 1;\ntrue satisfies __Same<typeof n, 1>;"
    );
  });

  test("fails when the type is another one", () => {
    expect(stateOf(EXACT, "")).toBe("holds");
    expect(stateOf(EXACT, "a.ts(2,6): error TS1360: no")).toBe("not-exact");
  });

  test("does not take a name that is not there for a wrong type", () => {
    expect(stateOf(EXACT, "a.ts(2,16): error TS2304: no")).toBe("other-error");
  });

  test("is refused when the gates cannot read it", () => {
    expect(() => parseCases("//=> n: 1")).toThrow("not a case");
  });
});

test("an error that belongs to no case is a stray", () => {
  const { strays } = judge(
    "a.ts",
    parseCases(MISUSE).cases,
    readDiagnostics("a.ts(9,1): error TS2304: no")
  );
  expect(strays).toHaveLength(1);
});

describe("known failures", () => {
  const known = [{ id: "a", state: "accepted", why: "", until: "phase 2" }];
  const failure = { id: "a", state: "accepted", place: "a.ts:1", detail: "" };

  test("a known failure passes", () => {
    expect(checkKnown(known, [failure])).toEqual([]);
  });

  test("a new failure, a changed one, one that is gone and one listed twice do not", () => {
    expect(checkKnown([], [failure])).toHaveLength(1);
    expect(checkKnown(known, [{ ...failure, state: "long" }])).toHaveLength(1);
    expect(checkKnown(known, [])[0]).toContain("may only get shorter");
    expect(checkKnown([...known, ...known], [failure])).toHaveLength(1);
  });
});

describe("public declarations", () => {
  test("any and unknown are found with their path", () => {
    const text = `export interface A { readonly b: unknown; c(d: any): void }
declare const e: (f: unknown) => void;`;
    expect(looseTypes("a.d.ts", text)).toEqual([
      { type: "unknown", path: "A.b", line: 1 },
      { type: "any", path: "A.c.d", line: 1 },
      { type: "unknown", path: "e.f", line: 2 },
    ]);
  });

  test("a question of a conditional type and the limit of a parameter are not", () => {
    expect(
      looseTypes(
        "a.d.ts",
        "type A<T extends unknown> = T extends Promise<unknown> ? 1 : 2;"
      )
    ).toEqual([]);
  });
});

describe("casts", () => {
  test("as, any and the @ts- comments are found, and as const is not", () => {
    const text = `const a = b as string;
const c = [1] as const;
const d: any = 1;
// @ts-ignore: no
const e = d;`;
    expect(escapes("a.ts", text).map(({ line }) => line)).toEqual([1, 3, 4]);
  });

  test("a fragment that does not parse is read line by line", () => {
    expect(escapes("a.ts", "f(x as Y), g({", true)).toHaveLength(1);
    expect(escapes("a.ts", "f(x) // as text, not a cast\n g({", true)).toEqual(
      []
    );
  });

  test("the blocks of a guide keep their lines", () => {
    expect(codeBlocks("text\n```ts fragment\na\n```\n")).toEqual([
      { code: "a\n", extension: ".ts", fragment: true, line: 3 },
    ]);
  });
});
