/** `serve()` mounted in Hono, the same on every runtime. */
import { serve } from "@strait/ts/serve";
import { Hono } from "hono";
import { mount } from "hono/mount";
import { optionsFrom } from "./definitions.js";

export const makeApp = (env) => {
  const app = new Hono();
  app.all("/api/strait", mount(serve(optionsFrom(env))));
  return app;
};
