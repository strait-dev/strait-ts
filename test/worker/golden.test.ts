import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DescMessage, JsonValue } from "@bufbuild/protobuf";
import { fromBinary, fromJson, toBinary, toJson } from "@bufbuild/protobuf";

import {
  ServerMessageSchema,
  WorkerMessageSchema,
} from "../../src/worker/_generated/worker/v1/worker_pb";
import { GOLDEN_DIR } from "./fake-gateway";

const sides: readonly [string, DescMessage][] = [
  ["server", ServerMessageSchema],
  ["worker", WorkerMessageSchema],
];

describe("SDK-066: the generated codec reads and writes every golden message of protocol 1.0", () => {
  for (const [side, schema] of sides) {
    const names = readdirSync(join(GOLDEN_DIR, side))
      .filter((file) => file.endsWith(".binpb"))
      .map((file) => file.slice(0, -".binpb".length));

    test(`SDK-066: the ${side} golden files are all there`, () => {
      expect(names.length).toBe(17);
    });

    for (const name of names) {
      test(`SDK-066: ${side}/${name} decodes to its JSON twin and encodes to the same bytes`, () => {
        const bytes = new Uint8Array(
          readFileSync(join(GOLDEN_DIR, side, `${name}.binpb`))
        );
        const twin = JSON.parse(
          readFileSync(join(GOLDEN_DIR, side, `${name}.json`), "utf8")
        ) as JsonValue;
        const decoded = fromBinary(schema, bytes);
        const fromTwin = fromJson(schema, twin);
        // A twin may spell out a zero value that protobuf JSON leaves out, so both sides go through the codec.
        expect(toJson(schema, decoded)).toEqual(toJson(schema, fromTwin));
        expect(toBinary(schema, fromTwin)).toEqual(bytes);
      });
    }
  }
});
