// Shared naming logic used by both generate-contracts.ts (full regeneration
// from the OpenAPI spec) and migrate-names.ts (in-place name refresh against
// the already-generated contracts.ts).

export type Method = "DELETE" | "GET" | "PATCH" | "POST" | "PUT";

export type NamingOperation = {
  readonly id: string;
  readonly tag: string;
  readonly method: Method;
  readonly path: string;
  readonly pathParamNames: readonly string[];
};

export type NamingDraft = {
  readonly action: string;
  readonly objectName: string;
  readonly parentSegment?: string | undefined;
  readonly operation: NamingOperation;
};

const methodOrder: Record<Method, number> = {
  DELETE: 0,
  GET: 1,
  PATCH: 2,
  POST: 3,
  PUT: 4,
};

const nonAlphaNumericPattern = /[^a-zA-Z0-9]+/gu;
const whitespacePattern = /\s+/u;
const camelCaseBoundaryPattern = /(?<before>[a-z0-9])(?<after>[A-Z])/gu;
const acronymBoundaryPattern = /(?<before>[A-Z]+)(?<after>[A-Z][a-z])/gu;
const versionSegmentPattern = /^v\d+$/iu;

const nonCollectionSegmentNames = new Set([
  "analytics",
  "health",
  "impact",
  "lineage",
  "metrics",
  "performance",
  "prefix",
  "ready",
  "stats",
  "status",
  "stream",
  "usage",
]);

export const sanitizeToken = (value: string): string =>
  value
    .replaceAll("{", "")
    .replaceAll("}", "")
    .replaceAll(nonAlphaNumericPattern, " ")
    .trim()
    .split(whitespacePattern)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

const splitIdentifierWords = (value: string): readonly string[] =>
  value
    .replaceAll("{", "")
    .replaceAll("}", "")
    .replace(camelCaseBoundaryPattern, "$<before> $<after>")
    .replace(acronymBoundaryPattern, "$<before> $<after>")
    .replaceAll(nonAlphaNumericPattern, " ")
    .trim()
    .split(whitespacePattern)
    .filter(Boolean)
    .map((part) => part.toLowerCase());

export const toPascalIdentifier = (value: string): string => {
  const words = splitIdentifierWords(value);
  if (words.length === 0) {
    return "Operation";
  }

  return words
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join("");
};

export const toCamelCase = (value: string): string => {
  const words = splitIdentifierWords(value);
  if (words.length === 0) {
    return "operation";
  }

  const [head, ...tail] = words;
  const tailPascal = tail
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join("");

  return `${head}${tailPascal}`;
};

export const singularizeToken = (value: string): string => {
  const words = [...splitIdentifierWords(value)];
  if (words.length === 0) {
    return "Item";
  }

  const lastIndex = words.length - 1;
  const last = words[lastIndex] ?? "";
  if (last.endsWith("ies") && last.length > 3) {
    words[lastIndex] = `${last.slice(0, -3)}y`;
  } else if (last.endsWith("ses") && last.length > 3) {
    words[lastIndex] = last.slice(0, -2);
  } else if (last.endsWith("s") && last.length > 1 && !last.endsWith("ss")) {
    words[lastIndex] = last.slice(0, -1);
  }

  return words
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join("");
};

export const toPathSegments = (path: string): readonly string[] =>
  path
    .split("/")
    .filter(Boolean)
    .filter((segment) => !versionSegmentPattern.test(segment));

const isPathParamSegment = (segment: string): boolean =>
  segment.startsWith("{") && segment.endsWith("}");

export const toDomainName = (tag: string): string => toCamelCase(tag);

const isCollectionSegment = (segment: string): boolean => {
  const lower = segment.toLowerCase();
  if (nonCollectionSegmentNames.has(lower)) {
    return false;
  }

  return lower.endsWith("s") && !lower.endsWith("ss");
};

const toActionFromPostSegment = (segment: string): string => {
  const token = sanitizeToken(segment);
  if (token.length === 0) {
    return "post";
  }

  return `${token.charAt(0).toLowerCase()}${token.slice(1)}`;
};

const inferGetNameParts = (
  primarySegment: string,
  lastSegment: string,
  hasPathParams: boolean,
  pathSegments: readonly string[],
  nonParamSegments: readonly string[]
): { readonly action: string; readonly objectSegment: string } => {
  if (!hasPathParams && lastSegment === primarySegment) {
    return { action: "list", objectSegment: primarySegment };
  }

  if (hasPathParams && isPathParamSegment(pathSegments.at(-1) ?? "")) {
    return {
      action: "get",
      objectSegment: nonParamSegments.at(-1) ?? primarySegment,
    };
  }

  return {
    action: isCollectionSegment(lastSegment) ? "list" : "get",
    objectSegment: lastSegment,
  };
};

const inferPostNameParts = (
  primarySegment: string,
  lastSegment: string,
  hasPathParams: boolean,
  nonParamSegments: readonly string[]
): { readonly action: string; readonly objectSegment: string } => {
  if (!hasPathParams && lastSegment === primarySegment) {
    return { action: "create", objectSegment: primarySegment };
  }

  if (lastSegment === primarySegment) {
    return { action: "create", objectSegment: primarySegment };
  }

  return {
    action: toActionFromPostSegment(lastSegment),
    objectSegment: nonParamSegments.at(-2) ?? primarySegment,
  };
};

const inferMethodNameParts = (
  method: Method,
  primarySegment: string,
  lastSegment: string,
  hasPathParams: boolean,
  pathSegments: readonly string[],
  nonParamSegments: readonly string[]
): { readonly action: string; readonly objectSegment: string } => {
  switch (method) {
    case "GET":
      return inferGetNameParts(
        primarySegment,
        lastSegment,
        hasPathParams,
        pathSegments,
        nonParamSegments
      );
    case "POST":
      return inferPostNameParts(
        primarySegment,
        lastSegment,
        hasPathParams,
        nonParamSegments
      );
    case "PATCH":
      return {
        action: "update",
        objectSegment: nonParamSegments.at(-1) ?? primarySegment,
      };
    case "PUT":
      return {
        action: "upsert",
        objectSegment: nonParamSegments.at(-1) ?? primarySegment,
      };
    case "DELETE":
      return {
        action: "delete",
        objectSegment: nonParamSegments.at(-1) ?? primarySegment,
      };
    default:
      return {
        action: "execute",
        objectSegment: primarySegment,
      };
  }
};

export const inferNamingDraft = (operation: NamingOperation): NamingDraft => {
  const pathSegments = toPathSegments(operation.path);
  const nonParamSegments = pathSegments.filter(
    (segment) => !isPathParamSegment(segment)
  );

  const primarySegment = nonParamSegments[0] ?? "operation";
  const lastSegment = nonParamSegments.at(-1) ?? primarySegment;
  const hasPathParams = operation.pathParamNames.length > 0;

  const nameParts = inferMethodNameParts(
    operation.method,
    primarySegment,
    lastSegment,
    hasPathParams,
    pathSegments,
    nonParamSegments
  );

  const objectName =
    nameParts.action === "list"
      ? sanitizeToken(nameParts.objectSegment)
      : singularizeToken(nameParts.objectSegment);

  const parentSegment =
    nonParamSegments.length >= 2 ? nonParamSegments.at(-2) : undefined;

  return {
    action: nameParts.action,
    objectName: objectName.length > 0 ? objectName : "Operation",
    parentSegment,
    operation,
  };
};

const buildNameCandidates = (entry: NamingDraft): string[] => {
  const baseName = `${entry.action}${entry.objectName}`;
  const candidates: string[] = [baseName];

  if (entry.operation.pathParamNames.length > 0) {
    const bySuffix = entry.operation.pathParamNames
      .map((paramName) => sanitizeToken(paramName))
      .filter(Boolean)
      .join("And");
    if (bySuffix.length > 0) {
      candidates.push(`${baseName}By${bySuffix}`);
    }
  }

  if (entry.parentSegment) {
    const parentPascal = toPascalIdentifier(entry.parentSegment);
    if (
      parentPascal.length > 0 &&
      !entry.objectName.toLowerCase().includes(parentPascal.toLowerCase())
    ) {
      candidates.push(`${entry.action}${parentPascal}${entry.objectName}`);
    }
  }

  candidates.push(
    `${baseName}${sanitizeToken(entry.operation.id.slice(0, 1).toUpperCase() + entry.operation.id.slice(1))}`
  );

  return candidates;
};

const pickFirstAvailableName = (
  candidates: readonly string[],
  usedNames: ReadonlySet<string>
): string | undefined => {
  for (const candidate of candidates) {
    const sanitized = candidate.replace(nonAlphaNumericPattern, "");
    if (!usedNames.has(sanitized) && sanitized.length > 0) {
      return sanitized;
    }
  }
};

const pickFallbackName = (
  baseName: string,
  usedNames: ReadonlySet<string>
): string => {
  let counter = 2;
  while (true) {
    const fallback = `${baseName}${counter}`;
    if (!usedNames.has(fallback)) {
      return fallback;
    }
    counter += 1;
  }
};

export const ensureUniqueName = (
  entries: readonly NamingDraft[],
  existingNames?: ReadonlySet<string>
): ReadonlyMap<string, string> => {
  const usedNames = new Set(existingNames ?? []);
  const result = new Map<string, string>();

  for (const entry of entries) {
    const candidates = buildNameCandidates(entry);
    const baseName = `${entry.action}${entry.objectName}`;
    const assigned =
      pickFirstAvailableName(candidates, usedNames) ??
      pickFallbackName(baseName, usedNames);

    usedNames.add(assigned);
    result.set(entry.operation.id, assigned);
  }

  return result;
};

export const normalizePublicFunctionName = (name: string): string => {
  if (name.length === 0) {
    return "operation";
  }

  return `${name.charAt(0).toLowerCase()}${name.slice(1)}`;
};

export const deriveDomainMethodSeed = (
  globalName: string,
  draft: NamingDraft,
  tag: string
): string => {
  const domainResourceSingular = singularizeToken(tag);
  const domainResourcePlural = toPascalIdentifier(tag);
  const nameWithoutActionPrefix = globalName.slice(draft.action.length);

  const stripDomainPrefix = (prefix: string): string | undefined => {
    if (!nameWithoutActionPrefix.startsWith(prefix)) {
      return;
    }

    const suffix = nameWithoutActionPrefix.slice(prefix.length);
    if (suffix.length === 0) {
      return draft.action;
    }

    return `${draft.action}${suffix}`;
  };

  return (
    stripDomainPrefix(domainResourcePlural) ??
    stripDomainPrefix(domainResourceSingular) ??
    globalName
  );
};

export type ResolvedNames = {
  readonly functionName: string;
  readonly domainName: string;
  readonly domainMethodName: string;
};

export const resolveAllNames = (
  operations: readonly NamingOperation[]
): ReadonlyMap<string, ResolvedNames> => {
  const sorted = [...operations].sort((a, b) => {
    if (a.path !== b.path) {
      return a.path.localeCompare(b.path);
    }

    if (a.method !== b.method) {
      return methodOrder[a.method] - methodOrder[b.method];
    }

    return a.id.localeCompare(b.id);
  });

  const namingOperations = [...sorted].sort((a, b) => {
    const aDepth = toPathSegments(a.path).length;
    const bDepth = toPathSegments(b.path).length;
    if (aDepth !== bDepth) {
      return aDepth - bDepth;
    }

    if (a.path !== b.path) {
      return a.path.localeCompare(b.path);
    }

    return methodOrder[a.method] - methodOrder[b.method];
  });

  const namingDrafts = namingOperations.map((operation) =>
    inferNamingDraft(operation)
  );
  const globalNames = ensureUniqueName(namingDrafts);

  const byDomain = new Map<string, NamingDraft[]>();
  for (const draft of namingDrafts) {
    const key = draft.operation.tag;
    const current = byDomain.get(key) ?? [];
    current.push(draft);
    byDomain.set(key, current);
  }

  const domainMethodNames = new Map<string, string>();

  for (const [tag, items] of byDomain.entries()) {
    const tagFirstSegment = toCamelCase(tag).toLowerCase();
    const tagFirstSegmentSingular =
      singularizeToken(tagFirstSegment).toLowerCase();

    const itemSeeds = items.map((item) => {
      const globalName =
        globalNames.get(item.operation.id) ??
        `${item.action}${item.objectName}`;
      const seed = deriveDomainMethodSeed(globalName, item, tag);
      return { item, seed };
    });

    const seedCounts = new Map<string, number>();
    for (const { seed } of itemSeeds) {
      seedCounts.set(seed, (seedCounts.get(seed) ?? 0) + 1);
    }

    const seeds: NamingDraft[] = itemSeeds.map(({ item, seed }) => {
      let finalSeed = seed;
      if ((seedCounts.get(seed) ?? 0) > 1) {
        const firstSegment = toPathSegments(
          item.operation.path
        )[0]?.toLowerCase();
        const isLegacy =
          firstSegment !== undefined &&
          firstSegment !== tagFirstSegment &&
          firstSegment !== tagFirstSegmentSingular;
        if (isLegacy) {
          const restPart = seed.startsWith(item.action)
            ? seed.slice(item.action.length)
            : seed;
          finalSeed = `${item.action}Legacy${restPart}`;
        }
      }

      return {
        ...item,
        action: toCamelCase(finalSeed),
        objectName: "",
      };
    });

    const uniqueDomainNames = ensureUniqueName(seeds);
    for (const item of items) {
      const resolved =
        uniqueDomainNames.get(item.operation.id) ??
        globalNames.get(item.operation.id) ??
        item.operation.id;
      domainMethodNames.set(
        item.operation.id,
        normalizePublicFunctionName(resolved)
      );
    }
  }

  const result = new Map<string, ResolvedNames>();
  for (const operation of sorted) {
    const globalName = normalizePublicFunctionName(
      globalNames.get(operation.id) ?? operation.id
    );
    result.set(operation.id, {
      functionName: globalName,
      domainName: toDomainName(operation.tag),
      domainMethodName:
        domainMethodNames.get(operation.id) ??
        normalizePublicFunctionName(globalName),
    });
  }

  return result;
};
