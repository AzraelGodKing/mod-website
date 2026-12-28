// Emails to buyers when their order moves to Printing or Shipped. Sent through Resend
// (RESEND_API_KEY) or, if the Worker has one, a Cloudflare Email Service binding (EMAIL),
// from PRINTS_EMAIL_FROM, e.g. "Azrael's Prints <orders@mail.azraelsmods.com>".
// Each kind goes out once per order; order.emails remembers when.

export const EMAIL_KINDS = ["printing", "shipped", "received"];

const longDate = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

export function emailConfigured(env) {
  return Boolean(env.PRINTS_EMAIL_FROM && (env.EMAIL || env.RESEND_API_KEY));
}

const escape = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function statusEmail(kind, order, settings, origin) {
  const shop = settings?.name || "Print shop";
  const what = order.itemTitle ? `${order.itemTitle}${order.quantity > 1 ? ` × ${order.quantity}` : ""}${order.color ? ` (${order.color})` : ""}` : "your custom print";
  const first = String(order.name || "").split(/\s+/)[0] || "there";
  const orderLink = order.payToken ? `${origin}/pay/${order.id}?t=${order.payToken}` : origin;
  const claim = order.claims?.at(-1);
  const linesFor = {
    printing: [`Hi ${first},`, `Good news: ${what} is on the printer now.`, "I'll email you again when it ships."],
    shipped: [
      `Hi ${first},`,
      `${what[0].toUpperCase()}${what.slice(1)} is finished and on its way to you.`,
      order.trackingNote ? `Tracking: ${order.trackingNote}` : "",
      "Thanks for ordering. I hope you love it!",
    ],
    received: [
      `Hi ${first},`,
      `Your order shows as delivered. I hope ${what} arrived in one piece!`,
      order.retireAt
        ? `If it arrived broken or isn't what you ordered, you can ask for a reprint or a refund until ${longDate(order.retireAt)}. Send photos of the problem from your order page: ${orderLink}`
        : "",
      "After that the order is closed.",
    ],
    claim: [
      `Hi ${first},`,
      claim?.state === "approved-reprint"
        ? `I've looked at your photos and I'm reprinting ${what}. I'll email you when it ships.`
        : claim?.state === "approved-refund"
          ? `I've looked at your photos and I'm refunding your order. The refund goes back the way you paid; it can take a few days to show.`
          : "I've looked at your photos, and I'm not able to offer a reprint or refund for this one.",
      claim?.reply ? claim.reply : "",
    ],
  };
  const lines = linesFor[kind] ?? linesFor.printing;
  const body = lines.filter(Boolean);
  const subject = {
    printing: `Your order ${order.number} is printing`,
    shipped: `Your order ${order.number} has shipped`,
    received: `Your order ${order.number} was delivered`,
    claim: `About your claim on order ${order.number}`,
  }[kind] ?? `Your order ${order.number}`;
  const footer = `Order ${order.number} · ${shop}${settings?.contactEmail ? ` · Questions? Just reply to this email.` : ""}`;
  const text = [...body, "", `— ${shop}`, origin, "", footer].join("\n");
  const html = `<!doctype html><html><body style="margin:0;background:#f6f1ea;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1f1b16">
<div style="max-width:520px;margin:0 auto;padding:28px 20px">
<p style="font-size:13px;letter-spacing:.12em;text-transform:uppercase;font-weight:700;color:#c24f14;margin:0 0 12px">${escape(shop)}</p>
<div style="background:#fffdf9;border:1px solid #e2d8cb;border-radius:14px;padding:22px">
<p style="margin:0 0 6px;font-size:13px;color:#6a6157">Order <b style="font-family:ui-monospace,Menlo,Consolas,monospace;color:#1f1b16">${escape(order.number)}</b></p>
${body.map((line) => `<p style="font-size:16px;line-height:1.55;margin:12px 0">${escape(line).replace(escape(orderLink), `<a href="${escape(orderLink)}" style="color:#c24f14">your order page</a>`)}</p>`).join("\n")}
</div>
<p style="font-size:13px;color:#6a6157;margin:16px 4px">${escape(footer)}<br><a href="${escape(origin)}" style="color:#c24f14">${escape(origin.replace(/^https?:\/\//, ""))}</a></p>
</div></body></html>`;
  return { subject, text, html };
}

export async function sendEmail(env, { to, subject, text, html, replyTo }, fetchImpl = fetch) {
  if (env.EMAIL) {
    const result = await env.EMAIL.send({ to, from: env.PRINTS_EMAIL_FROM, subject, text, html, ...(replyTo ? { replyTo } : {}) });
    return { id: result?.messageId ?? "" };
  }
  const response = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: env.PRINTS_EMAIL_FROM, to: [to], subject, text, html, ...(replyTo ? { reply_to: replyTo } : {}) }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Resend said ${response.status}${body.message ? `: ${body.message}` : ""}`);
  return { id: body.id ?? "" };
}

// ---- Free-plan limits and the queue ----------------------------------------------------
// Resend's free plan sends 100 emails a day and 3,000 a month. Past either, an email waits in
// email-queue/ and the hourly cron sends it once there is room again (the next UTC day, or
// the next month). The counts live in meta/email-usage.json. A Cloudflare EMAIL binding is
// not limited here.

export const USAGE_KEY = "meta/email-usage.json";
export const QUEUE_PREFIX = "email-queue/";
export const NOTICE_SHARE = 0.8;

export function emailLimits(env) {
  if (env.EMAIL) return { daily: Infinity, monthly: Infinity, provider: "cloudflare" };
  const number = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback);
  return {
    daily: number(env.PRINTS_EMAIL_DAILY_LIMIT, 100),
    monthly: number(env.PRINTS_EMAIL_MONTHLY_LIMIT, 3000),
    provider: "resend",
  };
}

export function rollUsage(usage, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const next = { day, dayCount: 0, month, monthCount: 0, months: {}, notices: {}, ...(usage ?? {}) };
  next.months = { ...(next.months ?? {}) };
  if (next.day !== day) Object.assign(next, { day, dayCount: 0 });
  if (next.month !== month) {
    if (next.month) next.months[next.month] = next.monthCount;
    Object.assign(next, { month, monthCount: 0 });
  }
  // Keep a year of monthly totals.
  for (const key of Object.keys(next.months).sort().slice(0, -12)) delete next.months[key];
  return next;
}

export function hasRoom(usage, limits) {
  return usage.dayCount < limits.daily && usage.monthCount < limits.monthly;
}

// When the next email can go: the next UTC midnight, or the 1st of next month.
export function resumesAt(usage, limits, now = new Date()) {
  if (usage.monthCount >= limits.monthly) return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
  if (usage.dayCount >= limits.daily) return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
  return null;
}

// The "time to upgrade" note for /admin and Discord, or null while well under the limits.
export function upgradeNotice(usage, limits, queued = 0) {
  if (limits.provider !== "resend") return null;
  const nearMonth = usage.monthCount >= limits.monthly * NOTICE_SHARE;
  if (!queued && !nearMonth && usage.dayCount < limits.daily) return null;
  const parts = [`Hey, the shop has sent ${usage.monthCount} emails this month and ${usage.dayCount} today.`];
  parts.push(`Resend's free plan stops at ${limits.daily} a day and ${limits.monthly.toLocaleString("en-US")} a month.`);
  if (queued) parts.push(`${queued} ${queued === 1 ? "email is" : "emails are"} waiting and will go out when the limit resets.`);
  parts.push("Upgrade to a paid Resend plan so buyers aren't kept waiting.");
  return { text: parts.join(" "), queued, level: queued || usage.monthCount >= limits.monthly ? "limit" : "near" };
}

export async function readUsage(bucket, now = new Date()) {
  const object = await bucket.get(USAGE_KEY);
  let stored = null;
  try {
    stored = object ? JSON.parse(await object.text()) : null;
  } catch {}
  return rollUsage(stored, now);
}

export async function writeUsage(bucket, usage) {
  await bucket.put(USAGE_KEY, JSON.stringify(usage), { httpMetadata: { contentType: "application/json" } });
}

export async function queuedEmails(bucket) {
  const keys = [];
  let cursor;
  do {
    const page = await bucket.list({ prefix: QUEUE_PREFIX, cursor, limit: 1000 });
    keys.push(...page.objects.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys.sort();
}

const quotaError = (error) => /quota|rate.?limit|429/i.test(String(error?.message ?? error));

// Sends now if there is room, otherwise queues. Returns { sent: {id} } or { queued: {at, resumesAt} }.
export async function deliver(env, bucket, message, meta = {}, now = new Date(), fetchImpl = fetch) {
  const limits = emailLimits(env);
  const usage = await readUsage(bucket, now);
  const queue = async () => {
    const key = `${QUEUE_PREFIX}${now.toISOString().replace(/[-:.TZ]/g, "")}-${crypto.randomUUID().slice(0, 6)}.json`;
    await bucket.put(key, JSON.stringify({ ...message, ...meta, queuedAt: now.toISOString() }), {
      httpMetadata: { contentType: "application/json" },
    });
    await writeUsage(bucket, usage);
    return { queued: { at: now.toISOString(), resumesAt: resumesAt(usage, limits, now) } };
  };
  // Older queued emails go first, so a new one never jumps the line.
  if (!hasRoom(usage, limits) || (limits.provider === "resend" && (await queuedEmails(bucket)).length)) return queue();
  try {
    const sent = await sendEmail(env, message, fetchImpl);
    usage.dayCount += 1;
    usage.monthCount += 1;
    await writeUsage(bucket, usage);
    return { sent };
  } catch (error) {
    if (!quotaError(error)) throw error;
    // Resend counted differently than we did (other sends on the same account): trust it.
    usage.dayCount = Math.max(usage.dayCount, limits.daily);
    return queue();
  }
}

// The hourly cron: send what fits. onSent(entry, result) records it on the order.
export async function drainQueue(env, bucket, onSent, now = new Date(), fetchImpl = fetch) {
  const limits = emailLimits(env);
  const usage = await readUsage(bucket, now);
  let sent = 0;
  for (const key of await queuedEmails(bucket)) {
    if (!hasRoom(usage, limits)) break;
    const object = await bucket.get(key);
    if (!object) continue;
    const entry = JSON.parse(await object.text());
    try {
      const result = await sendEmail(env, entry, fetchImpl);
      usage.dayCount += 1;
      usage.monthCount += 1;
      sent += 1;
      await bucket.delete(key);
      await onSent?.(entry, result);
    } catch (error) {
      if (quotaError(error)) {
        usage.dayCount = Math.max(usage.dayCount, limits.daily);
        break;
      }
      // A bad address won't get better: drop it and say so in the logs.
      console.log(JSON.stringify({ event: "prints-email-queue", key, error: String(error) }));
      await bucket.delete(key);
      await onSent?.(entry, null, String(error));
    }
  }
  await writeUsage(bucket, usage);
  return { sent, left: (await queuedEmails(bucket)).length, usage };
}
