// SDK-042: the core suite on Deno, as the browser-target bundle run by `deno run`. `--allow-env` because
// serve() reads STRAIT_SIGNING_SECRET and STRAIT_API_URL from the environment, as it does on Deno Deploy.
import { declareSuite, reportsOf, runScript, scriptFile } from "./harness";
import { deno, denoPath } from "./matrix/runtimes";

declareSuite(
  "SDK-042",
  "Deno",
  await reportsOf(denoPath !== undefined, async () =>
    runScript([
      denoPath ?? "deno",
      "run",
      "--no-prompt",
      "--allow-env",
      await scriptFile(),
    ])
  ),
  deno.missing
);
