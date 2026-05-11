import { describe, expect, test } from "bun:test";

import { DecodeError } from "../src/errors";

describe("DecodeError JSON serialization", () => {
  test("toJSON omits body and cause", () => {
    const err = DecodeError.make({
      message: "bad shape",
      body: { secret_api_key: "sk_live_DONTLEAKME" },
      cause: new Error("inner — also DONTLEAKME"),
    });

    const serialized = JSON.parse(JSON.stringify(err));
    expect(serialized).toEqual({ _tag: "DecodeError", message: "bad shape" });
    expect(JSON.stringify(err)).not.toContain("DONTLEAKME");
  });

  test("toJSON returns the same shape across instances", () => {
    const a = DecodeError.make({ message: "x" });
    const b = DecodeError.make({ message: "y", body: { huge: "data" } });
    expect((a as { toJSON: () => unknown }).toJSON()).toEqual({
      _tag: "DecodeError",
      message: "x",
    });
    expect((b as { toJSON: () => unknown }).toJSON()).toEqual({
      _tag: "DecodeError",
      message: "y",
    });
  });

  test("err.body remains readable on the instance even though toJSON omits it", () => {
    const err = DecodeError.make({ message: "x", body: { kept: 1 } });
    expect(err.body).toEqual({ kept: 1 });
  });
});
