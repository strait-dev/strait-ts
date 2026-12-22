import { toExpressHandler } from "@strait/ts/serve/express";
import express from "express";
import { optionsFrom } from "./definitions.js";

const app = express();
app.post("/api/strait", toExpressHandler(optionsFrom(process.env)));
const server = app.listen(0, "127.0.0.1", () => {
  console.log("LISTENING", server.address().port);
});
