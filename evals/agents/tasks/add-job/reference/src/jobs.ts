import { defineError, defineJob } from "@strait/ts";
import { Schema } from "effect";

export const InvalidEmail = defineError("invalid_email", { retry: false });

export const sendWelcomeEmail = defineJob(
  {
    slug: "send-welcome-email",
    input: Schema.Struct({ userId: Schema.String, email: Schema.String }),
    output: Schema.Struct({ sent: Schema.Boolean, email: Schema.String }),
    errors: [InvalidEmail],
  },
  async (input) => {
    if (!input.email.includes("@")) {
      throw new InvalidEmail();
    }
    return { sent: true, email: input.email };
  }
);
