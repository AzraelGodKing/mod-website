// Download gains per day, in the admin's own time zone.
//
// Every hourly refresh saves one reading: each mod's running totals (this site's clicks,
// Thunderstore, Nexus, Steam subscribers) at that moment. A day's gain is the last reading
// of the day minus the reading taken at the midnight that started it. Today's gain is the
// latest reading minus last midnight's, so it grows through the day, one refresh at a time.

const SCHEMA = `CREATE TABLE IF NOT EXISTS download_readings (
  at TEXT PRIMARY KEY,
  totals TEXT NOT NULL
)`;

// The cron runs on the hour, a few seconds late. A reading this close after midnight
// still counts as the midnight reading.
const SLACK_MS = 10 * 60 * 1000;
const DAY_MS = 86400000;
// About 13 months of hourly readings, a few kilobytes each.
const KEEP_DAYS = 400;

/** @typedef {{ site?: number, thunderstore?: number, nexus?: number, steam?: number }} ModTotals */
/** @typedef {{ at: string, totals: Record<string, ModTotals> }} Reading */

/** @type {WeakMap<object, Promise<unknown>>} */
const ready = new WeakMap();

function ensureTable(db) {
  let promise = ready.get(db);
  if (!promise) {
    promise = db.prepare(SCHEMA).run();
    promise.catch(() => ready.delete(db));
    ready.set(db, promise);
  }
  return promise;
}

const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/**
 * The running totals of every mod, from a snapshot that already has the site counts
 * (withSiteCounts). Missing numbers are left out, never written as zero.
 *
 * @param {Record<string, any>} mods
 * @returns {Record<string, ModTotals>}
 */
export function readingTotals(mods) {
  /** @type {Record<string, ModTotals>} */
  const totals = {};
  for (const [key, stats] of Object.entries(mods ?? {})) {
    const entry = {
      site: num(stats?.site?.downloads),
      thunderstore: num(stats?.thunderstore?.downloads),
      nexus: num(stats?.nexus?.downloads),
      steam: num(stats?.steam?.subscriptions),
    };
    for (const field of Object.keys(entry)) if (entry[field] === undefined) delete entry[field];
    totals[key] = entry;
  }
  return totals;
}

/**
 * Saves one reading and drops readings older than KEEP_DAYS.
 *
 * @param {D1Database} db
 * @param {Record<string, any>} mods  snapshot mods with site counts
 * @param {Date} [now]
 */
export async function recordReading(db, mods, now = new Date()) {
  await ensureTable(db);
  await db.batch([
    db.prepare("INSERT OR REPLACE INTO download_readings (at, totals) VALUES (?1, ?2)").bind(now.toISOString(), JSON.stringify(readingTotals(mods))),
    db.prepare("DELETE FROM download_readings WHERE at < ?1").bind(new Date(now.getTime() - KEEP_DAYS * DAY_MS).toISOString()),
  ]);
}

/** @param {string} timeZone */
export function validTimeZone(timeZone) {
  if (!timeZone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

const formatters = new Map();
function partsIn(timeZone, ms) {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  return { year: +parts.year, month: +parts.month, day: +parts.day, hour: +parts.hour, minute: +parts.minute, second: +parts.second };
}

/** Milliseconds the zone is ahead of UTC at that instant. */
function offsetAt(timeZone, ms) {
  const p = partsIn(timeZone, ms);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** The zone's calendar date ("YYYY-MM-DD") at an instant. */
export function localDate(timeZone, ms) {
  const p = partsIn(timeZone, ms);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** The instant the zone's day `date` begins. */
export function localMidnight(timeZone, date) {
  const wall = Date.parse(`${date}T00:00:00Z`);
  let guess = wall - offsetAt(timeZone, wall);
  // A second pass settles days where the offset changes (daylight saving).
  guess = wall - offsetAt(timeZone, guess);
  return guess;
}

const shiftDate = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** @returns {Reading | null} */
function parseRow(row) {
  if (!row) return null;
  try {
    return { at: String(row.at), totals: JSON.parse(String(row.totals)) };
  } catch {
    return null;
  }
}

/**
 * Gains between two readings, per mod. `store` is Thunderstore + Nexus downloads; Steam
 * subscribers stay on their own because they are not downloads. A source missing from
 * either reading has no gain (null), not zero. Totals that fall (a store correcting its
 * count) count as no gain.
 *
 * @param {Reading} from
 * @param {Reading} to
 */
export function gainsBetween(from, to) {
  /** @type {Record<string, { site: number | null, store: number | null, steam: number | null }>} */
  const out = {};
  const diff = (a, b) => (typeof a === "number" && typeof b === "number" ? Math.max(0, b - a) : null);
  for (const [key, now] of Object.entries(to.totals)) {
    const then = from.totals[key] ?? {};
    // A mod added since the earlier reading starts from zero on the site.
    const site = diff(from.totals[key] ? then.site : 0, now.site);
    let store = null;
    for (const field of ["thunderstore", "nexus"]) {
      const gain = diff(then[field], now[field]);
      if (gain !== null) store = (store ?? 0) + gain;
    }
    out[key] = { site, store, steam: diff(then.steam, now.steam) };
  }
  return out;
}

/**
 * Gains per day for the last `days` days of the zone, today included, and today's gains
 * per reading (one an hour). Days from before the first reading are filled from the
 * older UTC daily tables, when given, and marked approx.
 *
 * @param {D1Database} db
 * @param {{ days?: number, timeZone?: string, now?: Date, utcHistory?: (days: number) => Promise<{ days: string[], mods: Record<string, { site: number[], store: (number | null)[] }> } | null> }} options
 */
export async function dailyGains(db, { days = 14, timeZone = "UTC", now = new Date(), utcHistory } = {}) {
  await ensureTable(db);
  const zone = validTimeZone(timeZone);
  const span = Math.min(Math.max(Math.trunc(days) || 14, 1), 90);
  const nowMs = now.getTime();
  const today = localDate(zone, nowMs);
  const dayList = [];
  for (let back = span - 1; back >= 0; back -= 1) dayList.push(shiftDate(today, -back));
  const starts = dayList.map((day) => localMidnight(zone, day));
  const todayStart = starts[starts.length - 1];

  const latestAt = (ms) =>
    db.prepare("SELECT at, totals FROM download_readings WHERE at <= ?1 ORDER BY at DESC LIMIT 1").bind(new Date(ms).toISOString());
  const results = await db.batch([
    ...starts.map((ms) => latestAt(ms + SLACK_MS)),
    latestAt(nowMs),
    db.prepare("SELECT at, totals FROM download_readings ORDER BY at ASC LIMIT 1"),
    db.prepare("SELECT at, totals FROM download_readings WHERE at > ?1 AND at <= ?2 ORDER BY at ASC").bind(new Date(todayStart + SLACK_MS).toISOString(), now.toISOString()),
  ]);
  const rowsOf = (result) => result?.results ?? [];
  const atStart = starts.map((_ms, at) => parseRow(rowsOf(results[at])[0]));
  const latest = parseRow(rowsOf(results[starts.length])[0]);
  const first = parseRow(rowsOf(results[starts.length + 1])[0]);
  const todayReadings = rowsOf(results[starts.length + 2]).map(parseRow).filter(Boolean);

  /** @type {Record<string, { site: (number | null)[], store: (number | null)[], steam: (number | null)[] }>} */
  const mods = {};
  const entry = (key) =>
    (mods[key] ??= { site: dayList.map(() => null), store: dayList.map(() => null), steam: dayList.map(() => null) });
  const dayInfo = dayList.map((day, at) => ({ day, today: at === dayList.length - 1, approx: false, since: null, noData: false }));

  const missing = [];
  dayList.forEach((_day, at) => {
    const isToday = at === dayList.length - 1;
    const end = isToday ? latest : atStart[at + 1];
    let start = atStart[at];
    // Readings began during this day (not at the next midnight): count from the first one.
    const firstMs = first ? Date.parse(first.at) : NaN;
    if (!start && firstMs > starts[at] && firstMs < (isToday ? nowMs + 1 : starts[at + 1])) {
      start = first;
      dayInfo[at].since = first.at;
    }
    if (!start || !end || Date.parse(end.at) <= Date.parse(start.at)) {
      // A day with only its first reading has nothing to compare yet.
      if (!start || dayInfo[at].since) {
        dayInfo[at].since = null;
        missing.push(at);
      } else dayInfo[at].noData = true;
      return;
    }
    for (const [key, gain] of Object.entries(gainsBetween(start, end))) {
      const series = entry(key);
      series.site[at] = gain.site;
      series.store[at] = gain.store;
      series.steam[at] = gain.steam;
    }
  });

  // Days before the first reading: the UTC daily tables, close enough to show.
  if (missing.length && utcHistory) {
    const old = await utcHistory(span + 1).catch(() => null);
    if (old) {
      const index = new Map(old.days.map((day, at) => [day, at]));
      for (const at of missing) {
        const from = index.get(dayList[at]);
        if (from === undefined) {
          dayInfo[at].noData = true;
          continue;
        }
        dayInfo[at].approx = true;
        for (const [key, series] of Object.entries(old.mods)) {
          const site = series.site[from] ?? 0;
          const store = series.store[from];
          if (!site && typeof store !== "number") continue;
          entry(key).site[at] = site;
          entry(key).store[at] = typeof store === "number" ? store : null;
        }
      }
    } else for (const at of missing) dayInfo[at].noData = true;
  } else for (const at of missing) dayInfo[at].noData = true;

  // Today, reading by reading: each one's gain over the one before.
  const hours = [];
  /** @type {Record<string, { site: (number | null)[], store: (number | null)[], steam: (number | null)[] }>} */
  const hourMods = {};
  let previous = atStart[atStart.length - 1] ?? null;
  for (const reading of todayReadings) {
    if (previous) {
      const slot = hours.length;
      hours.push({ from: previous.at, to: reading.at });
      for (const [key, gain] of Object.entries(gainsBetween(previous, reading))) {
        const series = (hourMods[key] ??= { site: [], store: [], steam: [] });
        series.site[slot] = gain.site;
        series.store[slot] = gain.store;
        series.steam[slot] = gain.steam;
      }
    }
    previous = reading;
  }
  for (const series of Object.values(hourMods))
    for (const field of ["site", "store", "steam"]) for (let slot = 0; slot < hours.length; slot += 1) series[field][slot] ??= null;

  return {
    timeZone: zone,
    updatedAt: latest?.at ?? null,
    firstReading: first?.at ?? null,
    days: dayInfo,
    mods,
    today: { hours, mods: hourMods },
  };
}
