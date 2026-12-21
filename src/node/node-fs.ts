/**
 * The Node edge of the SDK's file access: `FileSystem` and `Path` of Effect, on `node:fs/promises`, for the three
 * calls the bundle uses (read a file, write a file, make a folder). The SDK depends on no Effect platform package,
 * so this small layer stands in for one. Every other part of the bundle code is written against the services.
 *
 * @module
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { Effect, FileSystem, Layer, Path, PlatformError } from "effect";

const reasonOf = (cause: unknown): PlatformError.SystemErrorTag => {
  const code =
    typeof cause === "object" && cause !== null && "code" in cause
      ? cause.code
      : undefined;
  if (code === "ENOENT" || code === "ENOTDIR") {
    return "NotFound";
  }
  if (code === "EACCES" || code === "EPERM") {
    return "PermissionDenied";
  }
  if (code === "EEXIST") {
    return "AlreadyExists";
  }
  return "Unknown";
};

const attempt = <A>(
  method: string,
  path: string,
  run: () => Promise<A>
): Effect.Effect<A, PlatformError.PlatformError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      PlatformError.systemError({
        _tag: reasonOf(cause),
        module: "FileSystem",
        method,
        pathOrDescriptor: path,
        description: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  });

/** `FileSystem` (read, write, make a folder) and POSIX `Path`, on Node, Bun and Deno. */
export const NodeFileLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> =
  Layer.merge(
    FileSystem.layerNoop({
      readFile: (path) =>
        attempt("readFile", path, () => readFile(path)).pipe(
          Effect.map((buffer) => new Uint8Array(buffer))
        ),
      writeFile: (path, data) =>
        attempt("writeFile", path, () => writeFile(path, data)),
      makeDirectory: (path, options) =>
        attempt("makeDirectory", path, () =>
          mkdir(path, { recursive: options?.recursive ?? false })
        ).pipe(Effect.asVoid),
    }),
    Path.layer
  );
