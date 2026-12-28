/**
 * The values the test plants, and the search for them. Each has a core that nothing else holds, so a value that was
 * cut or put into another text is found too.
 */
export const PLANTED = {
  "API key": "strait_live_a11ce0f7d3b94c21",
  "signing secret": "whsec_planted_b0bb1e5e77a94d02_of_32_characters",
  "worker signing secret": "whsec_planted_5eedbed0c1a4f927_of_the_workers",
  "run token": "rt_planted_c0ffee5ad81f4e63",
  "job secret": "job-secret-d15ea5e0914b4aa4",
  input: "input-e1e7a9b2553c4f85",
  header: "header-f00dfeed11d84b06",
  output: "output-0ddba11c6b7e4917",
} as const;

export type Planted = keyof typeof PLANTED;

/** The 16 hex digits in a planted value. */
const CORE = /[0-9a-f]{16}/u;

/** The planted values a text holds: as they are, in part, or in base64. */
export const leaksIn = (text: string): readonly Planted[] =>
  (Object.keys(PLANTED) as Planted[]).filter((name) => {
    const value = PLANTED[name];
    const core = CORE.exec(value)?.[0] ?? value;
    return (
      text.includes(core) ||
      text.includes(btoa(value)) ||
      text.includes(btoa(core).slice(0, -2))
    );
  });

/** Where the SDK sends text besides the console. The console is read from outside, as the output of the process. */
export const SINKS = [
  /** The log lines of a run, sent to Strait over the run API. */
  "run logs",
  /** The notices of a worker, given to the `onNotice` of the customer. */
  "notices",
  /** The Effect logger at debug level, which only a program of `@strait/ts/effect` can turn on. */
  "debug log",
  /** What `console.log(error)` would print of each error the SDK gives to the code of the customer. */
  "errors",
] as const;
export type Sink = (typeof SINKS)[number];
export type Report = Readonly<Record<Sink, readonly string[]>> & {
  /** What ran, so an empty report cannot pass for a clean one. */
  readonly ran: readonly string[];
};
