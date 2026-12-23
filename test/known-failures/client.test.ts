/**
 * Bugs of the REST client that are not fixed yet, over real HTTP. See `test/support/known-failure.ts`.
 */

import { expect } from "bun:test";
import { RunId } from "../../src/client/ids";
import { createClient } from "../../src/client/promise";
import { raw, withApi } from "../support/contract-api";
import { knownFailure } from "../support/known-failure";

const RUN = { path: { run_id: RunId("run_1") } };
const ACCESS = { baseUrl: "http://127.0.0.1:1", apiKey: "k" };

knownFailure(
  "client-download-bytes",
  "a downloaded payload is the bytes of the file, as the contract describes the route",
  {
    observe: () =>
      withApi(
        { "download-run-payload": () => raw(200, '{"order":1}') },
        (api) =>
          createClient({ ...ACCESS, baseUrl: api.url })
            .runs.downloadPayload(RUN)
            .then(
              () => ({ code: undefined }),
              (error: { readonly code: string }) => ({ code: error.code })
            )
      ),
    today: (seen) => expect(seen.code).toBe("strait.decode"),
    wanted: (seen) => expect(seen.code).toBeUndefined(),
  }
);
