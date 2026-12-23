/** The command `create-strait`. It is only ever run, never imported, so it has no check of how it was started. */
import { main } from "./cli";
import { terminalPrompts } from "./prompts";

process.exitCode = await main({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  env: process.env,
  isTty: process.stdin.isTTY === true && process.stdout.isTTY === true,
  print: console.log,
  printError: console.error,
  prompts: terminalPrompts(),
  versions: process.versions,
});
