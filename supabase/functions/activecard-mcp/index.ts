import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createEdgeHandler } from "./bundle.js";

const handler = createEdgeHandler(Deno.env.toObject());

Deno.serve((request: Request) => handler(request));
