/**
 * A bucket in memory that speaks as much of S3 as the server of Strait uses for large values: put, get and delete of
 * one object. It checks no signature. `gateway.sh` starts it: `bun test/integration/objects.ts <port>`.
 */
import { serve } from "bun";

const objects = new Map<string, Uint8Array<ArrayBuffer>>();

serve({
  hostname: "127.0.0.1",
  port: Number(process.argv[2]),
  fetch: async (request) => {
    const { pathname } = new URL(request.url);
    if (request.method === "PUT") {
      objects.set(pathname, new Uint8Array(await request.arrayBuffer()));
      return new Response(null);
    }
    if (request.method === "DELETE") {
      objects.delete(pathname);
      return new Response(null, { status: 204 });
    }
    const bytes = objects.get(pathname);
    return bytes === undefined
      ? new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 })
      : new Response(bytes);
  },
});
