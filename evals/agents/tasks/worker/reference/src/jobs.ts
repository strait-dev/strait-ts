import { defineJob } from "@strait/ts";
import { Schema } from "effect";

export const transcodeVideo = defineJob(
  { slug: "transcode-video", input: Schema.Struct({ videoId: Schema.String }) },
  async (input) => ({ videoId: input.videoId, done: true })
);
