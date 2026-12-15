// "Popular this week" and "Rising" on the home page.
//
// Read from the daily tables the hourly refresh already fills (site_downloads_daily for this
// site's clicks, store_daily for Thunderstore, Nexus and Steam running totals), so it has weeks
// of history from day one. A mod's week is its gains over the last 7 UTC days, today included;
// "rising" compares that week with the 7 days before it.

const DAY_MS = 86400000;
const WEEK = 7;
// A mod needs this many new downloads in the week to rank at all, so one click is not a trend.
const MIN_WEEK = 5;
const ROW = 6;

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * Per-mod gains for each of the last `days` UTC days: site clicks plus the day's rise in
 * Thunderstore, Nexus and Steam subscriber totals. A total that falls counts as no gain.
 *
 * @param {{ key: string, day: string, count: number }[]} clicks
 * @param {{ key: string, day: string, thunderstore: number | null, nexus: number | null, steam: number | null }[]} stores  oldest first, from the day before the first day
 * @param {string[]} dayList
 */
export function dailyTotals(clicks, stores, dayList) {
  const index = new Map(dayList.map((day, at) => [day, at]));
  /** @type {Record<string, number[]>} */
  const mods = {};
  const series = (key) => (mods[key] ??= dayList.map(() => 0));
  for (const row of clicks) {
    const at = index.get(String(row.day));
    if (at !== undefined) series(String(row.key))[at] += Number(row.count ?? 0);
  }
  /** @type {Map<string, Record<string, number | null>>} */
  const last = new Map();
  for (const row of stores) {
    const key = String(row.key);
    const before = last.get(key);
    const at = index.get(String(row.day));
    if (before && at !== undefined) {
      for (const field of ["thunderstore", "nexus", "steam"]) {
        const now = row[field];
        const then = before[field];
        if (typeof now === "number" && typeof then === "number") series(key)[at] += Math.max(0, now - then);
      }
    }
    last.set(key, {
      thunderstore: row.thunderstore ?? before?.thunderstore ?? null,
      nexus: row.nexus ?? before?.nexus ?? null,
      steam: row.steam ?? before?.steam ?? null,
    });
  }
  return mods;
}

/**
 * Ranks mods from their daily gains (oldest day first, 14 days).
 *
 * @param {Record<string, number[]>} mods
 * @param {Set<string>} [known]  only these keys are ranked (the public catalog)
 */
export function rankTrending(mods, known) {
  const rows = [];
  for (const [key, days] of Object.entries(mods)) {
    if (known && !known.has(key)) continue;
    const week = days.slice(-WEEK).reduce((sum, value) => sum + value, 0);
    const before = days.slice(-2 * WEEK, -WEEK).reduce((sum, value) => sum + value, 0);
    if (week < MIN_WEEK) continue;
    rows.push({ key, week, before, spark: days.slice(-WEEK) });
  }
  const popular = [...rows].sort((a, b) => b.week - a.week || a.key.localeCompare(b.key)).slice(0, ROW);
  // Growth over the week before. A mod with almost nothing before counts from a floor of 5,
  // so a brand-new mod with a handful of downloads does not top a steady climber.
  const rising = rows
    .filter((row) => row.week > row.before)
    .map((row) => ({ ...row, growth: (row.week - row.before) / Math.max(row.before, MIN_WEEK), isNew: row.before === 0 }))
    .sort((a, b) => b.growth - a.growth || b.week - a.week || a.key.localeCompare(b.key))
    .slice(0, ROW);
  return {
    popular: popular.map(({ key, week, spark }) => ({ key, week, spark })),
    rising: rising.map(({ key, week, before, growth, isNew, spark }) => ({ key, week, before, growth: Math.round(growth * 100), isNew, spark })),
  };
}

/**
 * @param {D1Database} db
 * @param {Set<string>} [known]
 * @param {Date} [now]
 */
export async function trending(db, known, now = new Date()) {
  const { mods } = await recentGains(db, now);
  return { updatedAt: now.toISOString(), ...rankTrending(mods, known) };
}

/**
 * Downloads gained over the last 7 UTC days and the 7 before, in all and for the top mods.
 * @param {D1Database} db
 * @param {Set<string>} [known]
 */
export async function weekGains(db, known, now = new Date()) {
  const { mods } = await recentGains(db, now);
  let total = 0;
  let before = 0;
  const rows = [];
  for (const [key, days] of Object.entries(mods)) {
    if (known && !known.has(key)) continue;
    const week = days.slice(-WEEK).reduce((sum, value) => sum + value, 0);
    total += week;
    before += days.slice(-2 * WEEK, -WEEK).reduce((sum, value) => sum + value, 0);
    if (week > 0) rows.push({ key, week });
  }
  rows.sort((a, b) => b.week - a.week || a.key.localeCompare(b.key));
  return { total, before, top: rows.slice(0, 5) };
}

async function recentGains(db, now) {
  const dayList = [];
  for (let back = 2 * WEEK - 1; back >= 0; back -= 1) dayList.push(utcDay(now.getTime() - back * DAY_MS));
  const before = utcDay(Date.parse(`${dayList[0]}T00:00:00Z`) - DAY_MS);
  const read = async (sql, value) => {
    try {
      return (await db.prepare(sql).bind(value).all()).results ?? [];
    } catch {
      // The tables are made on the first download or refresh; until then nothing ranks.
      return [];
    }
  };
  const [clicks, stores] = await Promise.all([
    read("SELECT key, day, count FROM site_downloads_daily WHERE day >= ?1", dayList[0]),
    read("SELECT key, day, thunderstore, nexus, steam FROM store_daily WHERE day >= ?1 ORDER BY day", before),
  ]);
  return { mods: dailyTotals(clicks, stores, dayList) };
}
