/**
 * The parser of server-sent events, as the HTML standard says (section 9.2.6, "Interpreting an event stream"). The
 * client and `@strait/react` share it, so it imports nothing.
 *
 * @module
 */

/** One event of a stream. */
export interface SseEvent {
  /** Its data lines, joined with a line feed. */
  readonly data: string;
  /** Its name, when the server gave one. */
  readonly event: string | undefined;
}

const LINE_END = /\r\n|\r|\n/gu;

/**
 * Makes a parser of one stream. Each call takes the next piece of its text, cut anywhere, and gives the events that
 * are now whole. An event the stream did not finish is never given. `id` and `retry` are left out: Strait replays no
 * message.
 */
export const makeSseParser = (): ((text: string) => readonly SseEvent[]) => {
  let line = "";
  let data: string[] = [];
  let event: string | undefined;
  /** The last piece ended with CR, so an LF at the start of the next one belongs to the same line end. */
  let afterCr = false;

  const endLine = (whole: string): SseEvent | undefined => {
    if (whole === "") {
      const ended =
        data.length === 0 ? undefined : { data: data.join("\n"), event };
      data = [];
      event = undefined;
      return ended;
    }
    // A line that starts with a colon is a comment: its field has no name, so it is dropped with the unknown ones.
    const colon = whole.indexOf(":");
    const field = colon < 0 ? whole : whole.slice(0, colon);
    const rest = colon < 0 ? "" : whole.slice(colon + 1);
    const value = rest.startsWith(" ") ? rest.slice(1) : rest;
    if (field === "data") {
      data.push(value);
    } else if (field === "event") {
      event = value === "" ? undefined : value;
    }
  };

  return (piece) => {
    if (piece === "") {
      return [];
    }
    const text = afterCr && piece.startsWith("\n") ? piece.slice(1) : piece;
    afterCr = piece.endsWith("\r");
    const events: SseEvent[] = [];
    let start = 0;
    for (const end of text.matchAll(LINE_END)) {
      const ended = endLine(line + text.slice(start, end.index));
      line = "";
      start = end.index + end[0].length;
      if (ended !== undefined) {
        events.push(ended);
      }
    }
    line += text.slice(start);
    return events;
  };
};
