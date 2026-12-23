/**
 * `@strait/ts/eslint`: rules of ESLint for the code of `defineWorkflow`. They read the syntax alone, so they need no
 * type information, and they report only what they are sure of.
 *
 * @module
 */

/** The parts of a syntax node these rules read. Every parser of ESLint gives them. */
interface Node {
  readonly arguments?: readonly Node[];
  readonly callee?: Node;
  readonly expression?: Node | boolean;
  readonly name?: string | object;
  readonly object?: Node;
  readonly params?: readonly Node[];
  readonly parent?: Node | null;
  readonly property?: Node;
  readonly type: string;
}

/** What a rule needs of the context ESLint gives it. */
interface RuleContext {
  readonly report: (problem: {
    readonly node: never;
    readonly messageId: string;
    readonly data?: Record<string, string>;
  }) => void;
}

/**
 * A rule of {@link strait}, in the form ESLint 9 and 10 take.
 *
 * @example
 * ```ts
 * import strait, { type WorkflowRule } from "@strait/ts/eslint";
 *
 * const rule: WorkflowRule = strait.rules["await-step"];
 * ```
 */
export interface WorkflowRule {
  readonly create: (
    context: RuleContext
  ) => Record<string, (node: Node) => void>;
  readonly meta: {
    readonly type: "problem";
    readonly docs: { readonly description: string; readonly url: string };
    readonly messages: Record<string, string>;
    readonly schema: [];
  };
}

const isFunction = ({ type }: Node): boolean =>
  type === "ArrowFunctionExpression" || type === "FunctionExpression";

const nameOf = (node: Node | undefined): string | undefined =>
  node?.type === "Identifier" && typeof node.name === "string"
    ? node.name
    : undefined;

/** `step.run` of `step.run("a", code)`. */
const methodOf = (
  call: Node
): { readonly object: string; readonly method: string } | undefined => {
  if (
    call.type !== "CallExpression" ||
    call.callee?.type !== "MemberExpression"
  ) {
    return;
  }
  const object = nameOf(call.callee.object);
  const method = nameOf(call.callee.property);
  return object === undefined || method === undefined
    ? undefined
    : { object, method };
};

const BRANCHES = new Set(["all", "race", "select"]);
const STEPS = new Set([
  ...BRANCHES,
  "run",
  "sleep",
  "sleepUntil",
  "waitForEvent",
  "invoke",
  "patched",
]);
/** Calls that run the function they are given at once, so its code is code of the workflow too. */
const AT_ONCE = new Set([
  "every",
  "filter",
  "find",
  "flatMap",
  "forEach",
  "gen",
  "map",
  "reduce",
  "some",
]);

/**
 * The name the code around a node gives its step, or `undefined` when the node is not in the code of a workflow, or is
 * in a function of its own: the code of a step, or a helper that may be called in one.
 */
const stepNameAround = (node: Node): string | undefined => {
  let inside = node.parent;
  while (inside && !isFunction(inside)) {
    if (inside.type === "FunctionDeclaration") {
      return;
    }
    inside = inside.parent;
  }
  const parent = inside?.parent;
  if (!(inside && parent)) {
    return;
  }
  if (parent.type === "CallExpression") {
    if (nameOf(parent.callee) === "defineWorkflow") {
      return nameOf(inside.params?.[1]) ?? "step";
    }
    const method = parent.callee?.property;
    return AT_ONCE.has(nameOf(method) ?? "")
      ? stepNameAround(parent)
      : undefined;
  }
  // `{ charge: (s) => ... }` of `step.all("name", { ... })`
  const call = parent.type === "Property" ? parent.parent?.parent : undefined;
  const branches = call && methodOf(call);
  return branches &&
    BRANCHES.has(branches.method) &&
    branches.object === stepNameAround(call)
    ? (nameOf(inside.params?.[0]) ?? "step")
    : undefined;
};

const CLOCK_OR_RANDOM = new Set([
  "Date.now",
  "Math.random",
  "crypto.getRandomValues",
  "crypto.randomUUID",
  "performance.now",
]);

const URL = "https://github.com/strait-dev/strait-ts/blob/main/docs/lint.md";

const noClockOrRandom: WorkflowRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "No clock and no random value in the code of a workflow, outside of a step",
      url: URL,
    },
    messages: {
      changes:
        "Strait runs this code again on each call, so {{ value }} changes. Read it inside step.run, which saves it.",
    },
    schema: [],
  },
  create: (context) => {
    const check = (node: Node, value: string) => {
      if (stepNameAround(node) !== undefined) {
        context.report({
          node: node as never,
          messageId: "changes",
          data: { value },
        });
      }
    };
    return {
      CallExpression: (node: Node) => {
        const called = methodOf(node);
        const name = called && `${called.object}.${called.method}`;
        if (name !== undefined && CLOCK_OR_RANDOM.has(name)) {
          check(node, `${name}()`);
        }
      },
      NewExpression: (node: Node) => {
        if (nameOf(node.callee) === "Date" && node.arguments?.length === 0) {
          check(node, "new Date()");
        }
      },
    };
  },
};

const awaitStep: WorkflowRule = {
  meta: {
    type: "problem",
    docs: { description: "Each step of a workflow is awaited", url: URL },
    messages: {
      floating:
        "Await {{ step }}, or use yield* in Effect code. A run that ends with a step nobody awaited fails with strait.step_not_awaited.",
    },
    schema: [],
  },
  create: (context) => ({
    ExpressionStatement: (node: Node) => {
      const call = node.expression;
      const called = typeof call === "object" ? methodOf(call) : undefined;
      if (
        called &&
        STEPS.has(called.method) &&
        stepNameAround(node) === called.object
      ) {
        context.report({
          node: node as never,
          messageId: "floating",
          data: { step: `${called.object}.${called.method}` },
        });
      }
    },
  }),
};

const rules = {
  "no-clock-or-random": noClockOrRandom,
  "await-step": awaitStep,
} as const;

/**
 * The plugin for ESLint, for a flat configuration. `strait.configs.workflows` turns on both rules.
 *
 * @example
 * ```ts
 * // eslint.config.ts
 * import strait from "@strait/ts/eslint";
 *
 * export default [strait.configs.workflows];
 * ```
 */
const strait = {
  meta: { name: "@strait/ts" },
  rules,
  configs: {
    workflows: {
      name: "@strait/ts/workflows",
      plugins: { strait: { rules } },
      rules: {
        "strait/no-clock-or-random": "error",
        "strait/await-step": "error",
      },
    },
  },
} as const;

export default strait;
