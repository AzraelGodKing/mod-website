// Weekly summary for Azrael: one Discord message on the Monday 00:00 UTC run with the week's
// downloads, reviews, requests, followers, packs and game patches waiting on a check. It goes
// to the webhook saved in /admin (KV summary:webhook); with none saved nothing is sent.

export const SUMMARY_WEBHOOK_KEY = "summary:webhook";
const DAY_MS = 86400000;

const number = new Intl.NumberFormat("en-US");

async function count(db, sql, ...values) {
  try {
    const row = await db.prepare(sql).bind(...values).first();
    return Number(row?.n ?? 0);
  } catch {
    // A table that was never made (feature not used yet) counts as nothing.
    return 0;
  }
}

/**
 * Everything the summary says, for the last 7 days.
 * @param {D1Database} db
 * @param {{ week: { total: number, before: number, top: { key: string, week: number }[] }, unchecked: number, broke: { key: string, broke: number }[] }} extra
 */
export async function summaryFacts(db, extra, now = new Date()) {
  const since = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const [reviews, notesWaiting, requests, requestsWaiting, followers, packs] = await Promise.all([
    count(db, "SELECT COUNT(*) AS n FROM mod_reviews WHERE created_at >= ?1", since),
    count(db, "SELECT COUNT(*) AS n FROM mod_reviews WHERE status = 'pending'"),
    count(db, "SELECT COUNT(*) AS n FROM mod_requests WHERE created_at >= ?1", since),
    count(db, "SELECT COUNT(*) AS n FROM mod_requests WHERE status = 'pending'"),
    count(db, "SELECT COUNT(DISTINCT token) AS n FROM mod_follows WHERE created_at >= ?1", since),
    count(db, "SELECT COUNT(*) AS n FROM mod_packs WHERE created_at >= ?1", since),
  ]);
  return { ...extra, reviews, notesWaiting, requests, requestsWaiting, followers, packs };
}

/**
 * The Discord message.
 * @param {Awaited<ReturnType<typeof summaryFacts>>} facts
 * @param {(key: string) => string} nameOf
 */
export function summaryMessage(facts, nameOf, site = "https://azraelsmods.com") {
  const { week } = facts;
  const change = week.before ? Math.round(((week.total - week.before) / week.before) * 100) : null;
  const lines = [
    `**Downloads:** ${number.format(week.total)}${change === null ? "" : ` (${change >= 0 ? "▲" : "▼"} ${Math.abs(change)}% on the week before)`}`,
  ];
  if (week.top.length) lines.push(`**Most downloaded:** ${week.top.slice(0, 3).map((row) => `${nameOf(row.key)} (${number.format(row.week)})`).join(", ")}`);
  lines.push(
    `**New reviews:** ${facts.reviews}${facts.notesWaiting ? ` · ${facts.notesWaiting} ${facts.notesWaiting === 1 ? "note waits" : "notes wait"} for approval` : ""}`,
    `**New requests:** ${facts.requests}${facts.requestsWaiting ? ` · ${facts.requestsWaiting} waiting` : ""}`,
    `**New Discord followers:** ${facts.followers}`,
    `**Packs shared:** ${facts.packs}`,
  );
  if (facts.unchecked) lines.push(`**Mods not checked on the current patch:** ${facts.unchecked}`);
  if (facts.broke.length) lines.push(`**Players say broke:** ${facts.broke.slice(0, 5).map((row) => `${nameOf(row.key)} (${row.broke})`).join(", ")}`);
  return {
    username: "Azrael's Mods",
    allowed_mentions: { parse: [] },
    embeds: [{ title: "Your week on azraelsmods.com", url: `${site}/admin/`, description: lines.join("\n"), color: 0xc9a15b }],
  };
}
