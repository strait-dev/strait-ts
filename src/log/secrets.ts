/**
 * The one rule that keeps secrets out of what the SDK prints and gives to `onNotice`: every known secret is cut out of
 * a text, also when it is encoded (URL, base64, hex, JSON escapes, one inside another) or cut in lines, and so is
 * what has the shape of a secret of Strait.
 *
 * A text is read as bytes, with the place of each byte in the text. White space and line breaks are left out, so a
 * secret cut in lines is whole again; then escapes are undone a few times, and the secret is looked for in each form.
 *
 * @module
 */
import { Base64, Hex } from "effect/encoding";

/** What stands in the place of a secret. */
export const CUT_SECRET = "[secret]";

/** A secret shorter than this is not looked for: cutting it would cut words of the text. */
const SHORTEST = 4;
/** From this many bytes on, a secret is also looked for across line breaks and inside base64. */
const LONG = 8;
/** How many encodings, one inside another, are undone. */
const DEPTH = 3;
/** The most characters one character of a secret takes in a text, with its encodings. */
const GROWTH = 12;

const encoder = new TextEncoder();

interface Span {
  readonly from: number;
  readonly label: string;
  readonly to: number;
}

/** A text as bytes, one character for each byte, and where each byte stands in the text. */
interface View {
  readonly bytes: string;
  readonly from: readonly number[];
  readonly to: readonly number[];
}

class ViewBuilder {
  private readonly parts: string[] = [];
  private readonly from: number[] = [];
  private readonly to: number[] = [];

  add(byte: number, from: number, to: number): void {
    this.parts.push(String.fromCharCode(byte));
    this.from.push(from);
    this.to.push(to);
  }

  addText(text: string, from: number, to: number): void {
    for (const byte of encoder.encode(text)) {
      this.add(byte, from, to);
    }
  }

  view(): View {
    return { bytes: this.parts.join(""), from: this.from, to: this.to };
  }
}

// White space, a written-out line break such as \n, and the `' +` and line break that a printed long string is cut with.
const GAP = /\s+|\\+[nrt]|(?<quote>['"`])\s{0,8}\+\s{0,8}\n\s{0,64}\k<quote>/uy;

/** The bytes of a text without its white space and line breaks. */
const squeezed = (text: string): View => {
  const out = new ViewBuilder();
  let at = 0;
  while (at < text.length) {
    GAP.lastIndex = at;
    const gap = GAP.exec(text);
    if (gap === null) {
      const char = String.fromCodePoint(text.codePointAt(at) ?? 0);
      out.addText(char, at, at + char.length);
      at += char.length;
    } else {
      at += gap[0].length;
    }
  }
  return out.view();
};

const PERCENT = /%(?<hex>[0-9A-Fa-f]{2})/uy;
const UNICODE =
  /\\+u(?<hex>[0-9A-Fa-f]{4})(?:\\+u(?<low>[Dd][C-Fc-f][0-9A-Fa-f]{2}))?/uy;
const ESCAPED = /\\(?<char>["'`\\/])/uy;
const WHITE = /^\s$/u;

/** An escape in the bytes of a text: how long it is, and the bytes it stands for. */
interface Escape {
  readonly bytes: Uint8Array;
  readonly length: number;
}

const matchAt = (pattern: RegExp, bytes: string, at: number) => {
  pattern.lastIndex = at;
  return pattern.exec(bytes);
};

const escapedText = (text: string): Uint8Array =>
  WHITE.test(text) ? new Uint8Array() : encoder.encode(text);

const percentAt = (bytes: string, at: number): Escape | undefined => {
  const found = matchAt(PERCENT, bytes, at);
  if (found === null) {
    return;
  }
  const byte = Number.parseInt(found.groups?.hex ?? "0", 16);
  return {
    length: found[0].length,
    bytes: WHITE.test(String.fromCharCode(byte))
      ? new Uint8Array()
      : Uint8Array.of(byte),
  };
};

const backslashAt = (bytes: string, at: number): Escape | undefined => {
  const unicode = matchAt(UNICODE, bytes, at);
  if (unicode !== null) {
    const { hex = "0", low } = unicode.groups ?? {};
    const units = [hex, ...(low === undefined ? [] : [low])];
    return {
      length: unicode[0].length,
      bytes: escapedText(
        String.fromCharCode(...units.map((unit) => Number.parseInt(unit, 16)))
      ),
    };
  }
  const found = matchAt(ESCAPED, bytes, at);
  return found === null
    ? undefined
    : {
        length: found[0].length,
        bytes: escapedText(found.groups?.char ?? ""),
      };
};

const escapeAt = (bytes: string, at: number): Escape | undefined => {
  switch (bytes[at]) {
    case "%":
      return percentAt(bytes, at);
    case "\\":
      return backslashAt(bytes, at);
    default:
      return;
  }
};

/** The view with one layer of percent encoding and JSON escapes undone, or nothing when it has none. */
const decoded = (view: View): View | undefined => {
  const { bytes } = view;
  const out = new ViewBuilder();
  let changed = false;
  let at = 0;
  while (at < bytes.length) {
    const from = view.from[at] ?? 0;
    const found = escapeAt(bytes, at);
    if (found === undefined) {
      out.add(bytes.charCodeAt(at), from, view.to[at] ?? 0);
      at += 1;
    } else {
      changed = true;
      const to = view.to[at + found.length - 1] ?? 0;
      for (const byte of found.bytes) {
        out.add(byte, from, to);
      }
      at += found.length;
    }
  }
  return changed ? out.view() : undefined;
};

/** The base64 characters that stand for the secret alone, for each place it may start at in a group of three bytes. */
const base64Forms = (secret: Uint8Array): readonly string[] =>
  [0, 1, 2].map((offset) => {
    const padded = new Uint8Array(offset + secret.length);
    padded.set(secret, offset);
    return Base64.encode(padded).slice(
      Math.ceil((offset * 8) / 6),
      Math.floor((padded.length * 8) / 6)
    );
  });

const standardBase64 = (bytes: string): string =>
  bytes.replaceAll("-", "+").replaceAll("_", "/");

const allOf = (
  text: string,
  part: string,
  found: (at: number) => void
): void => {
  if (part === "") {
    return;
  }
  for (
    let at = text.indexOf(part);
    at !== -1;
    at = text.indexOf(part, at + part.length)
  ) {
    found(at);
  }
};

/** Where a secret is in a text, in any of its forms. */
const longSpans = (views: readonly View[], secret: string): Span[] => {
  const spans: Span[] = [];
  const bytes = encoder.encode(secret);
  const raw = [secret, secret.replaceAll(" ", "+")].map(
    (form) => squeezed(form).bytes
  );
  const base64 = base64Forms(bytes);
  const hex = Hex.encode(bytes);
  for (const view of views) {
    const look = (text: string, forms: readonly string[]) => {
      for (const form of new Set(forms)) {
        allOf(text, form, (at) => {
          spans.push({
            from: view.from[at] ?? 0,
            to: view.to[at + form.length - 1] ?? 0,
            label: CUT_SECRET,
          });
        });
      }
    };
    look(view.bytes, raw);
    look(standardBase64(view.bytes), base64);
    look(view.bytes.toLowerCase(), [hex]);
  }
  return spans;
};

const LONE_SURROGATE = /\p{Surrogate}/u;

/** A part of a text in its URL form; a part that is no Unicode has none. */
const urlForm = (text: string): string =>
  LONE_SURROGATE.test(text) ? text : encodeURIComponent(text);

const shortSpans = (text: string, secret: string): Span[] => {
  const spans: Span[] = [];
  const forms = [secret, urlForm(secret), Base64.encode(secret)];
  for (const form of new Set(forms)) {
    allOf(text, form, (at) => {
      spans.push({ from: at, to: at + form.length, label: CUT_SECRET });
    });
  }
  return spans;
};

// What a secret looks like, for one the SDK was not told of: a key or signing secret of Strait, a bearer token, a JSON
// web token, and the password in a URL.
const SHAPES: readonly RegExp[] = [
  /(?:strait_(?:live|test|dev)_|whsec_|sk_(?:live|test)_)[\w-]{8,512}/gu,
  /(?<=\bBearer\s{1,8})[\w.~+/=-]{8,4096}/giu,
  /eyJ[\w-]{8,2048}\.[\w-]{8,4096}\.[\w-]{8,2048}/gu,
  /(?<=:\/\/[^\s/:@]{0,128}:)[^\s/@]{1,256}(?=@)/gu,
];

const shapeSpans = (text: string): Span[] =>
  SHAPES.flatMap((shape) =>
    [...text.matchAll(shape)].map((match) => ({
      from: match.index,
      to: match.index + match[0].length,
      label: CUT_SECRET,
    }))
  );

/** The text up to `limit`, with a label in the place of each span; spans that touch are one. */
const replaced = (
  text: string,
  spans: readonly Span[],
  limit: number
): string => {
  const sorted = [...spans].sort((a, b) => a.from - b.from || b.to - a.to);
  let out = "";
  let at = 0;
  for (const span of sorted) {
    if (span.from >= limit) {
      break;
    }
    if (span.to <= at) {
      continue;
    }
    if (span.from >= at) {
      out += text.slice(at, span.from) + span.label;
    }
    at = span.to;
  }
  return at < limit ? out + text.slice(at, limit) : out;
};

const TRUNCATED = "...[truncated]";

/**
 * `text` with each secret of `secrets`, and what looks like one, replaced by `[secret]`. A text longer than `limit`
 * is cut there, after its secrets, so that no part of one is left at its end.
 *
 * @internal
 */
export const cutSecrets = (
  text: string,
  secrets: Iterable<string>,
  limit = Number.POSITIVE_INFINITY
): string => {
  const known = [...new Set(secrets)].filter(
    (secret) => secret.trim().length >= SHORTEST
  );
  const longest = known.reduce((most, each) => Math.max(most, each.length), 0);
  // What is read goes further than what is kept, so a secret at the limit is seen whole.
  const read = text.slice(0, limit + longest * GROWTH + 8192);
  const spans = shapeSpans(read);
  const views: View[] = [];
  for (const secret of known) {
    if (encoder.encode(secret.trim()).length < LONG) {
      spans.push(...shortSpans(read, secret.trim()));
      continue;
    }
    if (views.length === 0) {
      let view: View | undefined = squeezed(read);
      for (let depth = 0; view !== undefined && depth <= DEPTH; depth += 1) {
        views.push(view);
        view = decoded(view);
      }
    }
    spans.push(...longSpans(views, secret.trim()));
  }
  const kept = replaced(read, spans, Math.min(limit, read.length));
  return text.length > limit ? `${kept}${TRUNCATED}` : kept;
};

/** A value of a call shorter than this is not cut out of an error message: it could be any word. */
const SHORTEST_VALUE = 8;
/** A long value is found by its first characters, so a part of it that an error quotes is found too. */
const PROBE = 32;

/** The strings and long numbers inside a JSON value. */
const leavesOf = (value: unknown): readonly string[] => {
  const leaves = new Set<string>();
  const seen = new Set<object>();
  const left: unknown[] = [value];
  while (left.length > 0) {
    const next = left.pop();
    if (typeof next === "string" || typeof next === "number") {
      const text = String(next);
      if (text.length >= SHORTEST_VALUE) {
        leaves.add(text);
      }
    } else if (typeof next === "object" && next !== null && !seen.has(next)) {
      // A schema may have made the value, so it may hold itself.
      seen.add(next);
      for (const each of Object.values(next)) {
        left.push(each);
      }
    }
  }
  return [...leaves];
};

const JSON_ESCAPES: Readonly<Record<string, string>> = {
  '"': '\\"',
  "\\": "\\\\",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
};

const jsonForm = (text: string): string =>
  text.replace(/["\\\n\r\t]/gu, (char) => JSON_ESCAPES[char] ?? char);

/**
 * `text` with each string and long number of `value`, such as the input of a call, replaced by `label`. A value of
 * fewer than 8 characters stays.
 *
 * @internal
 */
export const cutValues = (
  text: string,
  value: unknown,
  label: string
): string => {
  const spans: Span[] = [];
  for (const leaf of leavesOf(value)) {
    const start = leaf.slice(0, text.length);
    for (const form of new Set([start, jsonForm(start), urlForm(start)])) {
      const probe = form.slice(0, PROBE);
      allOf(text, probe, (at) => {
        let { length } = probe;
        while (length < form.length && text[at + length] === form[length]) {
          length += 1;
        }
        spans.push({ from: at, to: at + length, label });
      });
    }
  }
  return replaced(text, spans, text.length);
};
