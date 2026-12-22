import { makeApp } from "./hono-app.js";

let app;
export default {
  fetch: (request, env, ctx) => {
    app ??= makeApp(env);
    return app.fetch(request, env, ctx);
  },
};
