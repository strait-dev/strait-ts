import { defineJob } from "@strait/ts";
import { Schema } from "effect";

export const syncContact = defineJob(
  { slug: "sync-contact", input: Schema.Struct({ contactId: Schema.String }) },
  async (input) => ({ synced: input.contactId })
);
