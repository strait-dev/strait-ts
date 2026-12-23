/** The questions for a person at a terminal. Each gives `undefined` when the person cancels. */
import type { Readable, Writable } from "node:stream";
import { isCancel, select, text } from "@clack/prompts";
import type { TemplateName } from "./scaffold";
import { isTemplate, TEMPLATES } from "./scaffold";

export interface Prompts {
  readonly name: (
    problem: (name: string) => string | undefined
  ) => Promise<string | undefined>;
  readonly template: () => Promise<TemplateName | undefined>;
}

/** The prompts on a terminal, by default the one of the process. */
export const terminalPrompts = (
  streams: { readonly input?: Readable; readonly output?: Writable } = {}
): Prompts => ({
  name: async (problem) => {
    const answer = await text({
      message: "Name of the project",
      placeholder: "my-app",
      validate: (value) => problem(value ?? ""),
      ...streams,
    });
    return isCancel(answer) ? undefined : answer;
  },
  template: async () => {
    const answer = await select<string>({
      message: "Template",
      options: TEMPLATES.map(({ name, label, hint }) => ({
        value: name,
        label,
        hint,
      })),
      ...streams,
    });
    return !isCancel(answer) && isTemplate(answer) ? answer : undefined;
  },
});
