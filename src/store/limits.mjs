// Guard for Cloudflare's free-plan daily limits. When Workers KV (1,000 writes, 100,000 reads a
// day) or D1 runs out, the binding throws ("KV put() limit exceeded for the day.") and the
// request would end in a bare error. These helpers spot that error and answer with a clear 429
// that says when things work again: the free limits reset at 00:00 UTC.

const LIMIT_PATTERN = /limit exceeded|exceeded[^.]*limit|too many requests|\b429\b/i;

/** True for the error a KV or D1 binding throws once the day's free allowance is used up. */
export function isDailyLimitError(error) {
  const text = error instanceof Error ? `${error.message} ${error.cause instanceof Error ? error.cause.message : ""}` : String(error ?? "");
  return LIMIT_PATTERN.test(text);
}

/** The next 00:00 UTC, when the free limits reset. */
export function limitResetsAt(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

export const LIMIT_MESSAGE = "The site has used its free storage allowance for today. Some features are paused until it resets at 00:00 UTC.";

/**
 * The answer for a request that hit the daily limit: JSON for API calls (the site's pages
 * show a notice from it), plain text otherwise.
 * @param {Request} request
 */
export function limitResponse(request, now = new Date()) {
  const resetsAt = limitResetsAt(now);
  const retryAfter = String(Math.max(60, Math.ceil((resetsAt.getTime() - now.getTime()) / 1000)));
  const headers = { "retry-after": retryAfter, "cache-control": "no-store", "x-daily-limit": "1" };
  const wantsJson = new URL(request.url).pathname.startsWith("/api/") || (request.headers.get("accept") ?? "").includes("application/json");
  if (wantsJson) {
    return new Response(JSON.stringify({ error: LIMIT_MESSAGE, limit: true, resetsAt: resetsAt.toISOString() }), {
      status: 429,
      headers: { ...headers, "content-type": "application/json; charset=utf-8" },
    });
  }
  return new Response(`${LIMIT_MESSAGE}\nResets at ${resetsAt.toISOString()}.`, {
    status: 429,
    headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
  });
}
