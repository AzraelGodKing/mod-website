// After an order is marked Received the buyer has settings.claimDays (14) to ask for a reprint
// or refund, with at least one photo of the problem. With no claim in that time the hourly
// job retires the order (archived, not deleted). settings.keepDetailsDays after retiring, the
// buyer's personal details and claim photos are wiped; the record of the sale stays.

export const CLAIM_KINDS = ["reprint", "refund"];
export const CLAIM_DECISIONS = ["reprint", "refund", "decline"];
export const MAX_CLAIM_PHOTOS = 4;
export const MAX_CLAIM_PHOTO_BYTES = 8 * 1024 * 1024;
export const CLAIM_PHOTO_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const DAY = 86_400_000;
// Finished orders. The details-wipe clock starts when an order reaches one of these.
export const CLOSED_STATUSES = ["retired", "done", "declined"];

const text = (value, max) =>
  typeof value === "string" ? value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max) : "";

export function claimDays(settings) {
  const days = Math.round(Number(settings?.claimDays));
  return days >= 1 && days <= 90 ? days : 14;
}

// 0 means keep until deleted by hand.
export function keepDetailsDays(settings) {
  const value = settings?.keepDetailsDays;
  if (value === 0 || value === "0") return 0;
  const days = Math.round(Number(value));
  return days >= 1 && days <= 3650 ? days : 90;
}

// Called when the order's status changes to "received".
export function markReceived(order, settings, now = new Date()) {
  order.receivedAt = now.toISOString();
  order.retireAt = new Date(now.getTime() + claimDays(settings) * DAY).toISOString();
  return order;
}

export function openClaim(order) {
  const last = order.claims?.at(-1);
  return last && last.state === "open" ? last : null;
}

export function canClaim(order, now = new Date()) {
  return order.status === "received" && Boolean(order.retireAt) && now < new Date(order.retireAt) && !openClaim(order);
}

// Checks a buyer's claim form. photos: [{ type, size }]. Returns the fields to keep.
export function parseClaim(fields, photos, order, now = new Date()) {
  if (order.scrubbedAt) return { ok: false, error: "This order is closed." };
  if (openClaim(order)) return { ok: false, error: "You already sent a claim for this order. I'll get back to you by email." };
  if (order.status !== "received" || !order.retireAt) return { ok: false, error: "Claims open once your order has been delivered." };
  if (now >= new Date(order.retireAt)) return { ok: false, error: "The time to report a problem with this order has ended." };
  const kind = CLAIM_KINDS.includes(fields.kind) ? fields.kind : "";
  if (!kind) return { ok: false, error: "Pick a reprint or a refund." };
  const message = text(fields.message, 2000);
  if (message.length < 10) return { ok: false, error: "Tell me what's wrong with the print." };
  if (!photos.length) return { ok: false, error: "Add at least one photo that shows the problem." };
  if (photos.length > MAX_CLAIM_PHOTOS) return { ok: false, error: `Up to ${MAX_CLAIM_PHOTOS} photos, please.` };
  for (const photo of photos) {
    if (!CLAIM_PHOTO_TYPES[photo.type]) return { ok: false, error: "Photos need to be JPEG, PNG or WebP." };
    if (!(photo.size > 0) || photo.size > MAX_CLAIM_PHOTO_BYTES) return { ok: false, error: "Each photo needs to be under 8 MB." };
  }
  return { ok: true, kind, message };
}

export function claimPhotoKey(order, index, type) {
  return `claims/${order.id}/${index + 1}.${CLAIM_PHOTO_TYPES[type]}`;
}

export function isClaimPhotoKey(key) {
  return typeof key === "string" && /^claims\/[0-9]{14}-[a-f0-9]{6}\/[1-9]\.(jpg|png|webp)$/.test(key);
}

export function addClaim(order, { kind, message, photos }, now = new Date()) {
  order.claims = [...(order.claims ?? []), { kind, message, photos, at: now.toISOString(), state: "open" }];
  order.status = "claim";
  order.updatedAt = now.toISOString();
  return order;
}

// Admin's answer. A reprint goes back to Printing (and its emails can go out again); a refund
// or a decline retires the order. Returns the claim, or an error.
export function decideClaim(order, decision, reply, now = new Date()) {
  const claim = openClaim(order);
  if (!claim) return { ok: false, error: "This order has no open claim." };
  if (!CLAIM_DECISIONS.includes(decision)) return { ok: false, error: "Unknown decision." };
  claim.state = decision === "decline" ? "declined" : `approved-${decision}`;
  claim.decidedAt = now.toISOString();
  claim.reply = text(reply, 1000);
  if (decision === "reprint") {
    order.status = "printing";
    delete order.retireAt;
    const { printing, shipped, received, ...rest } = order.emails ?? {};
    order.emails = { ...rest, ...(printing ? { firstPrinting: printing } : {}) };
  } else {
    retire(order, now);
  }
  order.updatedAt = now.toISOString();
  return { ok: true, claim };
}

export function retire(order, now = new Date(), status = "retired") {
  order.status = status;
  order.retiredAt = now.toISOString();
  delete order.retireAt;
  return order;
}

// What the buyer's order page may know about claims.
export function publicClaim(order, now = new Date()) {
  const last = order.claims?.at(-1);
  return {
    claimUntil: order.status === "received" && order.retireAt ? order.retireAt : null,
    canClaim: canClaim(order, now),
    claim: last ? { kind: last.kind, state: last.state, at: last.at, reply: last.state === "open" ? "" : last.reply || "" } : null,
  };
}

// R2 metadata so the hourly job can find orders to retire or wipe without reading each one.
export function orderMetadata(order) {
  const meta = { status: String(order.status) };
  if (order.retireAt) meta.retireAt = order.retireAt;
  if (CLOSED_STATUSES.includes(order.status) && order.retiredAt && !order.scrubbedAt) meta.retiredAt = order.retiredAt;
  return meta;
}

// What the hourly job should do with an order, judged from its metadata.
export function dueAction(meta, settings, now = new Date()) {
  if (!meta) return null;
  if (meta.status === "received" && meta.retireAt && now >= new Date(meta.retireAt)) return "retire";
  const keep = keepDetailsDays(settings);
  if (keep && CLOSED_STATUSES.includes(meta.status) && meta.retiredAt && now.getTime() >= new Date(meta.retiredAt).getTime() + keep * DAY) return "scrub";
  return null;
}

// Removes everything that identifies the buyer. Keeps the number, item, amount, dates and
// the payment's transaction id, which are the shop's own sales records.
export function scrubOrder(order, now = new Date()) {
  const photos = (order.claims ?? []).flatMap((claim) => claim.photos ?? []);
  for (const key of ["name", "contact", "email", "discord", "message", "note", "trackingNote", "payToken", "paypalOrderId"]) delete order[key];
  if (order.paid) {
    for (const key of ["payerName", "payerEmail", "shipTo", "message", "fromName"]) delete order.paid[key];
  }
  order.payments = (order.payments ?? []).map(({ amount, currency, at, transactionId }) => ({ amount, currency, at, transactionId }));
  order.claims = (order.claims ?? []).map(({ kind, state, at, decidedAt }) => ({ kind, state, at, decidedAt }));
  order.emails = Object.fromEntries(Object.entries(order.emails ?? {}).map(([kind, info]) => [kind, { at: info?.at ?? info?.queuedAt ?? null }]));
  order.scrubbedAt = now.toISOString();
  return { order, photos };
}

export function claimWebhookBody(order, claim, settings, origin) {
  const lines = [
    `**Claim on ${order.number}**: ${order.name} asks for a ${claim.kind}`,
    order.itemTitle ? `${order.itemTitle} x${order.quantity}` : "Custom request",
    `${claim.photos.length} photo${claim.photos.length === 1 ? "" : "s"} attached`,
    `> ${claim.message.slice(0, 900).replace(/\n/g, "\n> ")}`,
    `${origin}/admin#orders`,
  ];
  return { username: settings?.name || "Print shop", content: lines.join("\n").slice(0, 1900), allowed_mentions: { parse: [] } };
}
