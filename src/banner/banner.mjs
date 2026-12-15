// Site banner: a short notice Azrael posts from /admin (server restart, big update) that shows
// at the top of every page without a deploy. Kept in KV under "banner"; it ends on its own at
// `until` when one is set. Visitors can close it; a new banner has a new id and shows again.

export const BANNER_KEY = "banner";
const TEXT_MAX = 200;

/**
 * Checks and tidies a banner from /admin. Returns { error } or { banner }.
 * @param {any} input
 */
export function cleanBanner(input, now = new Date()) {
  const text = String(input?.text ?? "").replace(/\s+/g, " ").trim();
  if (!text) return { error: "Write the notice first." };
  if (text.length > TEXT_MAX) return { error: `Keep it under ${TEXT_MAX} characters.` };
  let link = String(input?.link ?? "").trim();
  if (link) {
    // A site path, or a full https link.
    if (!link.startsWith("/") || link.startsWith("//")) {
      try {
        const url = new URL(link);
        if (url.protocol !== "https:") throw new Error("not https");
        link = url.href;
      } catch {
        return { error: "The link must start with / or https://" };
      }
    }
  }
  const tone = input?.tone === "warn" ? "warn" : "info";
  let until = null;
  if (input?.until) {
    const time = Date.parse(String(input.until));
    if (!Number.isFinite(time)) return { error: "That end time isn't a date." };
    if (time <= now.getTime()) return { error: "The end time is already past." };
    until = new Date(time).toISOString();
  }
  const id = [...crypto.getRandomValues(new Uint8Array(4))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return { banner: { id, text, link: link || null, tone, until, postedAt: now.toISOString() } };
}

/** The banner if it is still on. */
export function liveBanner(stored, now = new Date()) {
  if (!stored?.text) return null;
  if (stored.until && Date.parse(stored.until) <= now.getTime()) return null;
  return stored;
}
