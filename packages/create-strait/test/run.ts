/** Runs the command in the test process, so that its coverage counts. */
import type { Terminal } from "../src/cli";
import { main } from "../src/cli";

export const run = async (cwd: string, given: Partial<Terminal> = {}) => {
  const out: string[] = [];
  const errors: string[] = [];
  const asked: string[] = [];
  const code = await main({
    args: [],
    cwd,
    env: {},
    isTty: false,
    print: (text) => out.push(text),
    printError: (text) => errors.push(text),
    prompts: {
      name: () => {
        asked.push("name");
        return Promise.resolve("Asked Name");
      },
      template: () => {
        asked.push("template");
        return Promise.resolve("worker");
      },
    },
    versions: { node: "22.18.0" },
    ...given,
  });
  return { asked, code, errors: errors.join("\n"), out: out.join("\n") };
};
