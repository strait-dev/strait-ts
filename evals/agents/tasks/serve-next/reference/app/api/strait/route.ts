import { serve } from "@strait/ts";
import { resizeImage } from "../../../src/jobs";

export const POST = serve({ jobs: [resizeImage] });
