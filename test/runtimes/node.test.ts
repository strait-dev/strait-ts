// SDK-040: the core suite on Node 26, as the browser-target bundle run by `node`.
import { spawnSync } from "bun";
import {
  declareSuite,
  NODE,
  reportsOf,
  runScript,
  scriptFile,
} from "./harness";

const version =
  NODE === null
    ? "missing"
    : spawnSync([NODE, "--version"]).stdout.toString().trim();

declareSuite(
  "SDK-040",
  `Node ${version}`,
  await reportsOf(NODE !== null, async () =>
    runScript([NODE ?? "node", await scriptFile()])
  ),
  "put node 26 on PATH"
);
