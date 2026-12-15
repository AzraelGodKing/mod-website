import { test } from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { dailyGains, gainsBetween, localDate, localMidnight, readingTotals, recordReading } from "../src/downloads/daily.mjs";

const mod = (site, nexus, steam) => ({ site: { downloads: site }, nexus: nexus === null ? null : { downloads: nexus, unique: 0 }, thunderstore: null, steam: steam === null ? null : { subscriptions: steam } });

test("local midnight follows the zone, daylight saving included", () => {
  assert.equal(new Date(localMidnight("America/Chicago", "2026-12-13")).toISOString(), "2026-12-13T06:00:00.000Z");
  assert.equal(new Date(localMidnight("America/Chicago", "2026-07-04")).toISOString(), "2026-07-04T05:00:00.000Z");
  assert.equal(new Date(localMidnight("UTC", "2026-12-13")).toISOString(), "2026-12-13T00:00:00.000Z");
  assert.equal(localDate("America/Chicago", Date.parse("2026-12-14T05:30:00Z")), "2026-12-13");
});

test("readings leave out numbers a store did not give", () => {
  assert.deepEqual(readingTotals({ "a/b": mod(3, null, 7) }), { "a/b": { site: 3, steam: 7 } });
});

test("gains are the change between readings, never negative", () => {
  const gains = gainsBetween(
    { at: "x", totals: { "g/a": { site: 10, nexus: 100, thunderstore: 5, steam: 3 }, "g/b": { site: 1 } } },
    { at: "y", totals: { "g/a": { site: 15, nexus: 98, thunderstore: 9, steam: 4 }, "g/b": { site: 2, nexus: 50 }, "g/new": { site: 2 } } },
  );
  assert.deepEqual(gains["g/a"], { site: 5, store: 4, steam: 1 });
  assert.deepEqual(gains["g/b"], { site: 1, store: null, steam: null });
  assert.deepEqual(gains["g/new"], { site: 2, store: null, steam: null });
});

test("a day's gain is its last reading minus its midnight reading, in the admin's zone", async () => {
  const db = sqliteD1();
  const tz = "America/Chicago";
  // Saturday 2026-12-12 local midnight is 06:00Z.
  const at = (iso) => new Date(iso);
  await recordReading(db, { "g/a": mod(0, 100, 10) }, at("2026-12-12T05:00:20Z")); // Fri 11 PM
  await recordReading(db, { "g/a": mod(0, 100, 10) }, at("2026-12-12T06:00:20Z")); // Sat 12 AM: 10 downloads
  await recordReading(db, { "g/a": mod(2, 103, 10) }, at("2026-12-12T07:00:20Z")); // Sat 1 AM: +5
  await recordReading(db, { "g/a": mod(4, 106, 11) }, at("2026-12-13T05:00:20Z")); // Sat 11 PM
  await recordReading(db, { "g/a": mod(4, 107, 11) }, at("2026-12-13T06:00:20Z")); // Sun 12 AM
  await recordReading(db, { "g/a": mod(5, 107, 11) }, at("2026-12-13T08:00:20Z")); // Sun 2 AM
  await recordReading(db, { "g/a": mod(5, 110, 11) }, at("2026-12-13T09:00:20Z")); // Sun 3 AM

  const data = await dailyGains(db, { days: 3, timeZone: tz, now: at("2026-12-13T09:30:00Z") });
  assert.deepEqual(data.days.map((day) => day.day), ["2026-12-11", "2026-12-12", "2026-12-13"]);
  assert.equal(data.days[2].today, true);
  // Friday: readings began at 11 PM, so it counts from that first one.
  assert.equal(data.days[0].since, "2026-12-12T05:00:20.000Z");
  // Saturday: 12 AM to 12 AM. Sunday: 12 AM to the 3 AM reading.
  assert.deepEqual(data.mods["g/a"], { site: [0, 4, 1], store: [0, 7, 3], steam: [0, 1, 0] });
  assert.equal(data.updatedAt, "2026-12-13T09:00:20.000Z");
  assert.deepEqual(
    data.today.hours.map((slot) => [slot.from, slot.to]),
    [
      ["2026-12-13T06:00:20.000Z", "2026-12-13T08:00:20.000Z"],
      ["2026-12-13T08:00:20.000Z", "2026-12-13T09:00:20.000Z"],
    ],
  );
  assert.deepEqual(data.today.mods["g/a"], { site: [1, 0], store: [0, 3], steam: [0, 0] });

  // The same readings, read in UTC, split the days at 00:00Z instead.
  const utc = await dailyGains(db, { days: 2, timeZone: "UTC", now: at("2026-12-13T09:30:00Z") });
  assert.equal(utc.timeZone, "UTC");
  // Saturday UTC counts from the first reading (05:00Z) to the 07:00Z one; Sunday from there on.
  assert.deepEqual(utc.mods["g/a"].site, [2, 3]);
});

test("days before the first reading come from the UTC daily tables, marked approx", async () => {
  const db = sqliteD1();
  await recordReading(db, { "g/a": mod(5, 10, null) }, new Date("2026-12-13T00:00:10Z"));
  await recordReading(db, { "g/a": mod(6, 12, null) }, new Date("2026-12-13T05:00:10Z"));
  const utcHistory = async () => ({ days: ["2026-12-11", "2026-12-12"], mods: { "g/a": { site: [3, 1], store: [null, 4] } } });
  const data = await dailyGains(db, { days: 3, timeZone: "nowhere/bogus", now: new Date("2026-12-13T06:00:00Z"), utcHistory });
  assert.equal(data.timeZone, "UTC");
  assert.deepEqual(data.days.map((day) => day.approx), [true, true, false]);
  assert.deepEqual(data.mods["g/a"], { site: [3, 1, 1], store: [null, 4, 2], steam: [null, null, null] });
});

test("old readings are dropped after about 13 months", async () => {
  const db = sqliteD1();
  await recordReading(db, { "g/a": mod(1, null, null) }, new Date("2025-01-01T00:00:00Z"));
  await recordReading(db, { "g/a": mod(2, null, null) }, new Date("2026-12-13T00:00:00Z"));
  const { results } = await db.prepare("SELECT at FROM download_readings").all();
  assert.deepEqual(results.map((row) => row.at), ["2026-12-13T00:00:00.000Z"]);
});
