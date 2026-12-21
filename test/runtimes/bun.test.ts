// SDK-041: the core suite on Bun, in process.
import { declareSuite } from "./harness";
import { runCoreSuite } from "./suite";

declareSuite("SDK-041", "Bun", await runCoreSuite(), "");
