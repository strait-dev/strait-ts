/**
 * The URL of a handler and of each of its jobs. This module names no Effect type, so the Promise entry can show it.
 *
 * @module
 */
import { invalid } from "./invalid";

/** The URL of a handler, checked: an absolute `http` or `https` URL. */
export const handlerUrl = (url: string, field = "url"): URL => {
  if (!URL.canParse(url)) {
    throw invalid(
      field,
      `${field} is not an absolute URL. Pass the public URL of the serve() handler, such as https://shop.example.com/api/strait`
    );
  }
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw invalid(
      field,
      `${field} is a ${parsed.protocol} URL. Pass the http or https URL of the serve() handler`
    );
  }
  return parsed;
};

/**
 * The endpoint URL of one job: the handler URL with `?strait_job=<slug>`, which `serve()` routes a call by.
 *
 * @example
 * ```ts
 * import { jobEndpointUrl } from "@strait/ts";
 *
 * jobEndpointUrl("https://shop.example.com/api/strait", "send-email");
 * // "https://shop.example.com/api/strait?strait_job=send-email"
 * ```
 */
export const jobEndpointUrl = (url: string, slug: string): string => {
  const parsed = handlerUrl(url);
  parsed.searchParams.set("strait_job", slug);
  return parsed.toString();
};
