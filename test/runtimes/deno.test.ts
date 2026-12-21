// SDK-042: the core suite on Deno, as the browser-target bundle run by `deno run`. `--allow-env` because
// serve() reads STRAIT_SIGNING_SECRET and STRAIT_API_URL from the environment, as it does on Deno Deploy.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { which } from "bun";
import { declareSuite, reportsOf, runScript, scriptFile } from "./harness";

const installed = join(homedir(), ".deno", "bin", "deno");
const deno = which("deno") ?? (existsSync(installed) ? installed : null);

declareSuite(
  "SDK-042",
  "Deno",
  await reportsOf(deno !== null, async () =>
    runScript([
      deno ?? "deno",
      "run",
      "--no-prompt",
      "--allow-env",
      await scriptFile(),
    ])
  ),
  "install Deno 2 (curl -fsSL https://deno.land/install.sh | sh)"
);
