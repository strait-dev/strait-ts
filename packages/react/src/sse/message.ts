/** The data of an event: its JSON value, else its text. */
const parseData = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

/**
 * Keeps the data of one event, gives it to the handler of the user once, and returns it. A handler that throws is a
 * bug of the app: it is printed, and the stream goes on, as with a listener of `EventSource`.
 */
export const hearMessage = <T>(
  raw: string,
  keep: (data: T) => void,
  onMessage: ((data: unknown) => void) | undefined
): unknown => {
  const data = parseData(raw);
  keep(data as T);
  try {
    onMessage?.(data);
  } catch (error) {
    console.error("@strait/react: onMessage threw", error);
  }
  return data;
};
