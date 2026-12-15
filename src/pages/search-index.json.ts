import type { APIRoute } from "astro";
import { searchIndex } from "../data/search-index";

// Fetched by the quick search the first time it opens.
export const GET: APIRoute = () =>
  new Response(JSON.stringify(searchIndex()), {
    headers: { "content-type": "application/json; charset=utf-8" },
  });
