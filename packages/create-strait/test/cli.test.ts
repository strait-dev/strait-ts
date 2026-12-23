/** The command as a person, a CI job or a coding agent runs it. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import manifest from "../package.json";
import { terminalPrompts } from "../src/prompts";
import { run } from "./run";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "create-strait-"));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

const agent = (name: string) => ({ npm_config_user_agent: `${name}/1.0.0 x` });
const nameOf = (folder: string): unknown =>
  JSON.parse(readFileSync(join(cwd, folder, "package.json"), "utf-8")).name;

describe("with a name and a template", () => {
  test("makes the project in a folder with the name as a slug", async () => {
    const { asked, code, out } = await run(cwd, {
      args: ["My Shop!", "--template", "worker"],
    });
    expect(code).toBe(0);
    expect(asked).toEqual([]);
    expect(nameOf("my-shop")).toBe("my-shop");
    expect(out).toContain("cd my-shop");
    expect(existsSync(join(cwd, "my-shop", ".gitignore"))).toBe(true);
    expect(existsSync(join(cwd, "my-shop", "gitignore"))).toBe(false);
  });

  test("a long name is cut to what a Worker can have, with no dash at the end", async () => {
    await run(cwd, {
      args: [`${"a".repeat(62)} b`, "--template=serve-cloudflare"],
    });
    const [folder = ""] = readdirSync(cwd);
    expect(folder).toBe("a".repeat(62));
    expect(
      readFileSync(join(cwd, folder, "wrangler.toml"), "utf-8")
    ).toStartWith(`name = "${folder}"\n`);
  });

  test.each([
    ["npm", ["npm install", "npm test", "npm run dev", "npm run call"]],
    ["pnpm", ["pnpm install", "pnpm run test", "pnpm run dev"]],
    ["bun", ["bun install", "bun run test", "bun run dev", "bun run call"]],
  ] as const)(
    "says the next steps for %s, each on a line of its own",
    async (manager, steps) => {
      const { out } = await run(cwd, {
        args: ["shop", "-t", "serve-hono"],
        env: agent(manager),
      });
      const lines = out.split("\n").map((line) => line.trim());
      for (const step of ["cd shop", ...steps]) {
        expect(lines).toContain(step);
      }
    }
  );

  test("npm that kept --template for itself still gives the template", async () => {
    const npm = agent("npm");
    const split = await run(cwd, {
      args: ["one", "serve-hono"],
      env: { ...npm, npm_config_template: "true" },
    });
    const joined = await run(cwd, {
      args: ["two"],
      env: { ...npm, npm_config_template: "serve-bun" },
    });
    expect(split.out).toContain("Made one from the template serve-hono");
    expect(joined.out).toContain("Made two from the template serve-bun");
  });

  test("says when Node is too old for the template, or Bun is needed", async () => {
    const old = { node: "22.17.1" };
    const args = (name: string, template: string) => ({
      args: [name, `--template=${template}`],
      versions: old,
    });
    expect((await run(cwd, args("a", "worker"))).out).toContain(
      "needs Node 22.18.0 or later, and this is Node 22.17.1"
    );
    expect((await run(cwd, args("b", "serve-bun"))).out).toContain(
      "https://bun.sh"
    );
    const onBun = await run(cwd, {
      ...args("c", "worker"),
      env: agent("bun"),
    });
    expect(onBun.out).not.toContain("needs Node");
    const newer = await run(cwd, {
      ...args("d", "worker"),
      versions: { node: "24.0.0" },
    });
    expect(newer.out).not.toContain("needs Node");
  });
});

describe("a mistake ends with code 1, says the fix and writes nothing", () => {
  const cases: readonly (readonly [string, readonly string[], string])[] = [
    ["an unknown template", ["shop", "-t", "nope"], "serve-cloudflare"],
    ["an unknown option", ["shop", "--tmplate=worker"], "--tmplate"],
    ["--template without a value", ["shop", "--template"], "--template"],
    ["two names", ["my", "shop", "-t", "worker"], "my, shop"],
    ["a name with no letter or digit", ["!!!", "-t", "worker"], "a letter"],
  ];
  test.each([...cases])("%s", async (_, args, says) => {
    const { code, errors } = await run(cwd, { args });
    expect(code).toBe(1);
    expect(errors).toContain(says);
    expect(errors).toContain("--help");
    expect(readdirSync(cwd)).toEqual([]);
  });

  test("a folder with files, and a file with the name, are left as they are", async () => {
    mkdirSync(join(cwd, "shop"));
    writeFileSync(join(cwd, "shop", "mine.txt"), "keep");
    writeFileSync(join(cwd, "note"), "keep");
    const folder = await run(cwd, { args: ["shop", "-t", "worker"] });
    const file = await run(cwd, { args: ["note", "-t", "worker"] });
    expect([folder.code, file.code]).toEqual([1, 1]);
    expect(folder.errors).toContain("is not empty");
    expect(file.errors).toContain("is a file");
    expect(readdirSync(join(cwd, "shop"))).toEqual(["mine.txt"]);
    expect(readFileSync(join(cwd, "note"), "utf-8")).toBe("keep");
  });

  test("an empty folder is used", async () => {
    mkdirSync(join(cwd, "shop"));
    expect((await run(cwd, { args: ["shop", "-t", "worker"] })).code).toBe(0);
  });
});

describe("without a name or a template", () => {
  test("a person at a terminal is asked for what is missing", async () => {
    const both = await run(cwd, { isTty: true });
    expect(both.asked).toEqual(["name", "template"]);
    expect(nameOf("asked-name")).toBe("asked-name");
    const one = await run(cwd, { args: ["shop"], isTty: true });
    expect(one.asked).toEqual(["template"]);
  });

  test("a person who cancels gets nothing written", async () => {
    const none = () => Promise.resolve(undefined);
    const worker = () => Promise.resolve("worker" as const);
    const name = () => Promise.resolve("shop");
    for (const prompts of [
      { name: none, template: worker },
      { name, template: none },
    ]) {
      // biome-ignore lint/performance/noAwaitInLoops: one command at a time
      const { code, out } = await run(cwd, { isTty: true, prompts });
      expect(code).toBe(1);
      expect(out).toContain("Nothing was written");
    }
    expect(readdirSync(cwd)).toEqual([]);
  });

  test.each([
    ["no terminal", { isTty: false }],
    ["CI", { isTty: true, env: { CI: "true" } }],
    ["a coding agent with a terminal", { isTty: true, env: { AGENT: "1" } }],
  ] as const)("%s: no question, and the command to run", async (_, given) => {
    const { asked, code, errors } = await run(cwd, given);
    expect(code).toBe(1);
    expect(asked).toEqual([]);
    expect(errors).toContain(
      "npm create strait@latest my-app -- --template worker"
    );
    expect(errors).toContain("serve-vercel");
  });
});

describe("--help and --version", () => {
  test("--help shows the command of the package manager and each template", async () => {
    const { code, out } = await run(cwd, {
      args: ["--help"],
      env: agent("pnpm"),
    });
    expect(code).toBe(0);
    expect(out).toContain("pnpm create strait@latest my-app --template worker");
    for (const name of ["worker", "serve-hono", "serve-bun", "serve-vercel"]) {
      expect(out).toContain(name);
    }
  });

  test("started with Bun and no package manager, it is Bun", async () => {
    const { out } = await run(cwd, {
      args: ["-h"],
      versions: { node: "24.0.0", bun: "1.5.0" },
    });
    expect(out).toContain("bunx create-strait@latest");
  });

  test("the command itself prints its version and ends with code 0", async () => {
    const { argv } = process;
    const log = spyOn(console, "log").mockImplementation(() => undefined);
    try {
      process.argv = [...argv.slice(0, 2), "--version"];
      await import("../src/index");
      expect(log).toHaveBeenCalledWith(manifest.version);
      expect(process.exitCode).toBe(0);
    } finally {
      process.argv = argv;
      log.mockRestore();
    }
  });
});

describe("the prompts", () => {
  const terminal = () => {
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    return { input, output };
  };

  test("a name is typed, and a bad one is asked for again", async () => {
    const streams = terminal();
    const problems: string[] = [];
    const answer = terminalPrompts(streams).name((name) => {
      problems.push(name);
      return name === "" ? "needed" : undefined;
    });
    streams.input.write("\r");
    streams.input.write("shop");
    streams.input.write("\r");
    expect(await answer).toBe("shop");
    expect(problems).toEqual(["", "shop"]);
  });

  test("a template is picked with the arrows", async () => {
    const streams = terminal();
    const answer = terminalPrompts(streams).template();
    streams.input.write("\u001B[B");
    streams.input.write("\r");
    expect(await answer).toBe("serve-hono");
  });

  test("Ctrl-C gives no answer", async () => {
    const [one, two] = [terminal(), terminal()];
    const name = terminalPrompts(one).name(() => undefined);
    one.input.write("\u0003");
    expect(await name).toBeUndefined();
    const template = terminalPrompts(two).template();
    two.input.write("\u0003");
    expect(await template).toBeUndefined();
  });
});
