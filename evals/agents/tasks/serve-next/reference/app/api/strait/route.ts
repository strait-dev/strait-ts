import { serve } from "@strait/ts/serve";
import { resizeImage } from "../../../src/jobs";

export const POST = serve({ jobs: [resizeImage] });
