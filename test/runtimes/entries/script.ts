// The core suite as a script: Node and Deno run it and the runner reads one JSON line from stdout.
import { runCoreSuite } from "../suite";

const reports = await runCoreSuite();
console.log(JSON.stringify(reports));
