// The shop's data: settings, items and order requests. Plain JS with no Worker APIs, so
// test/prints.test.mjs can run it under Node. Everything that comes from the admin page or
// from a buyer goes through a clean* function before it is stored.

export const STATUSES = ["available", "made-to-order", "sold-out"];
export const ORDER_STATUSES = ["new", "replied", "printing", "shipped", "received", "claim", "done", "declined", "retired"];
export const MAX_ITEMS = 500;
export const MAX_MEDIA_PER_ITEM = 40;
export const MAX_ORDER_BYTES = 16 * 1024;
// One Worker request can carry about 100 MB, so bigger files go up in parts.
export const PART_BYTES = 20 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024;

export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif"];
export const VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime"];

export function defaultSettings() {
  return {
    name: "Azrael's Prints",
    tagline: "Small-batch 3D prints, made to order.",
    about:
      "Every piece is printed at home, one at a time. Watch the time-lapse on any item to see it come off the bed, then send a request and I'll get back to you about colours, size and price.",
    orderNote:
      "Prints with a price can be paid on Ko-fi right after you send the request. For anything else I'll reply with a total and a link to pay.",
    shippingFee: 0,
    paypalCheckout: true,
    kofiCheckout: true,
    kofiUrl: "https://ko-fi.com/azraelgodking",
    currency: "USD",
    contactEmail: "",
    acceptingOrders: true,
    // Days a buyer has to report a problem after an order is marked Received.
    claimDays: 14,
    // Days after an order retires before the buyer's details are wiped. 0 keeps them.
    keepDetailsDays: 90,
  };
}

export function emptyCatalog() {
  return { version: 1, updatedAt: null, settings: defaultSettings(), items: [] };
}

const text = (value, max) =>
  typeof value === "string" ? value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max) : "";

const line = (value, max) => text(value, max).replace(/\s+/g, " ");

export function slugify(value) {
  return line(value, 120)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

// Media keys are made by the Worker on upload: media/<yyyy-mm>/<random>-<name>.<ext>.
export function isMediaKey(key) {
  return typeof key === "string" && /^media\/\d{4}-\d{2}\/[a-z0-9][a-z0-9._-]{0,120}$/.test(key);
}

export function mediaKey(fileName, now = new Date(), random = crypto.randomUUID().slice(0, 8)) {
  const dot = String(fileName ?? "").lastIndexOf(".");
  const ext = dot > 0 ? slugify(String(fileName).slice(dot + 1)).slice(0, 5) : "";
  const base = slugify(dot > 0 ? String(fileName).slice(0, dot) : String(fileName ?? "")).slice(0, 40) || "file";
  const month = now.toISOString().slice(0, 7);
  return `media/${month}/${random}-${base}${ext ? `.${ext}` : ""}`;
}

export function contentTypeFor(key) {
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  return (
    {
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      png: "image/png",
      webp: "image/webp",
      avif: "image/avif",
      gif: "image/gif",
      mp4: "video/mp4",
      m4v: "video/mp4",
      webm: "video/webm",
      mov: "video/quicktime",
    }[ext] ?? "application/octet-stream"
  );
}

export function cleanSettings(input) {
  const base = defaultSettings();
  const value = input && typeof input === "object" ? input : {};
  const currency = line(value.currency, 3).toUpperCase();
  const email = line(value.contactEmail, 200);
  return {
    name: line(value.name, 80) || base.name,
    tagline: line(value.tagline, 160),
    about: text(value.about, 2000),
    orderNote: text(value.orderNote, 600),
    currency: /^[A-Z]{3}$/.test(currency) ? currency : base.currency,
    contactEmail: isEmail(email) ? email : "",
    emailUpdates: value.emailUpdates !== false,
    acceptingOrders: value.acceptingOrders !== false,
    shippingFee: cleanMoney(value.shippingFee) ?? 0,
    paypalCheckout: value.paypalCheckout !== false,
    kofiCheckout: value.kofiCheckout !== false,
    claimDays: Math.round(Number(value.claimDays)) >= 1 && Math.round(Number(value.claimDays)) <= 90 ? Math.round(Number(value.claimDays)) : base.claimDays,
    keepDetailsDays:
      String(value.keepDetailsDays) === "0" ? 0 : Math.round(Number(value.keepDetailsDays)) >= 1 && Math.round(Number(value.keepDetailsDays)) <= 3650 ? Math.round(Number(value.keepDetailsDays)) : base.keepDetailsDays,
    kofiUrl: /^https:\/\/ko-fi\.com\/[A-Za-z0-9_]{2,60}\/?$/.test(line(value.kofiUrl, 100)) ? line(value.kofiUrl, 100).replace(/\/$/, "") : base.kofiUrl,
  };
}

function cleanMedia(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object" || !isMediaKey(entry.key) || seen.has(entry.key)) continue;
    seen.add(entry.key);
    const type = entry.type === "video" ? "video" : "image";
    const media = { key: entry.key, type, alt: line(entry.alt, 200) };
    if (isMediaKey(entry.thumb)) media.thumb = entry.thumb;
    if (type === "video" && isMediaKey(entry.poster)) media.poster = entry.poster;
    if (type === "video") media.timelapse = entry.timelapse !== false;
    for (const size of ["width", "height", "duration"]) {
      const n = Number(entry[size]);
      if (Number.isFinite(n) && n > 0 && n < 100000) media[size] = Math.round(n * 10) / 10;
    }
    out.push(media);
    if (out.length >= MAX_MEDIA_PER_ITEM) break;
  }
  return out;
}

export function cleanMoney(value) {
  return cleanPrice(value);
}

function cleanPrice(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(String(value).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n >= 0 && n < 1_000_000 ? Math.round(n * 100) / 100 : null;
}

function cleanList(value, maxItems, maxLength) {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return [...new Set(list.map((entry) => line(entry, maxLength)).filter(Boolean))].slice(0, maxItems);
}

export function cleanItem(input, now = new Date()) {
  const value = input && typeof input === "object" ? input : {};
  const title = line(value.title, 120);
  if (!title) return { ok: false, error: "Every item needs a name." };
  const id = /^[a-z0-9-]{4,40}$/.test(value.id ?? "") ? value.id : crypto.randomUUID().slice(0, 12);
  const stamp = now.toISOString();
  return {
    ok: true,
    item: {
      id,
      slug: slugify(value.slug) || slugify(title) || id,
      title,
      summary: line(value.summary, 200),
      description: text(value.description, 5000),
      price: cleanPrice(value.price),
      priceNote: line(value.priceNote, 60),
      category: line(value.category, 40),
      material: line(value.material, 60),
      colors: cleanList(value.colors, 20, 30),
      size: line(value.size, 80),
      printTime: line(value.printTime, 40),
      status: STATUSES.includes(value.status) ? value.status : "available",
      featured: value.featured === true,
      published: value.published !== false,
      media: cleanMedia(value.media),
      createdAt: typeof value.createdAt === "string" && !Number.isNaN(Date.parse(value.createdAt)) ? value.createdAt : stamp,
      updatedAt: stamp,
    },
  };
}

// The whole catalog as the admin page sends it. Slugs are made unique so every item has
// its own address.
export function cleanCatalog(input, now = new Date()) {
  const value = input && typeof input === "object" ? input : {};
  const items = Array.isArray(value.items) ? value.items : [];
  if (items.length > MAX_ITEMS) return { ok: false, error: `At most ${MAX_ITEMS} items.` };
  const cleaned = [];
  const slugs = new Set();
  const ids = new Set();
  for (const [index, raw] of items.entries()) {
    const result = cleanItem(raw, now);
    if (!result.ok) return { ok: false, error: `Item ${index + 1}: ${result.error}` };
    const item = result.item;
    if (ids.has(item.id)) item.id = crypto.randomUUID().slice(0, 12);
    ids.add(item.id);
    let slug = item.slug;
    for (let n = 2; slugs.has(slug); n += 1) slug = `${item.slug}-${n}`;
    item.slug = slug;
    slugs.add(slug);
    cleaned.push(item);
  }
  return {
    ok: true,
    catalog: { version: 1, updatedAt: now.toISOString(), settings: cleanSettings(value.settings), items: cleaned },
  };
}

// What visitors get: published items only, nothing else changed.
export function publicCatalog(catalog) {
  const items = (catalog.items ?? []).filter((item) => item.published);
  return { updatedAt: catalog.updatedAt, settings: catalog.settings ?? defaultSettings(), items };
}

// Every media key still used by an item, so the admin page can tell which uploads are spare.
export function usedMediaKeys(catalog) {
  const keys = new Set();
  for (const item of catalog.items ?? []) {
    for (const media of item.media ?? []) {
      keys.add(media.key);
      if (media.thumb) keys.add(media.thumb);
      if (media.poster) keys.add(media.poster);
    }
  }
  return keys;
}

// A buyer's request. "website" is a hidden field people never fill in; bots usually do.
export function parseOrder(input, catalog, now = new Date()) {
  const value = input && typeof input === "object" ? input : {};
  if (line(value.website, 200)) return { ok: false, spam: true, error: "Request not accepted." };
  const name = line(value.name, 80);
  // Older pages sent one "contact" box; it counts as the email when it is one.
  const email = line(value.email ?? value.contact, 200).toLowerCase();
  const discord = line(value.discord, 60);
  if (!name) return { ok: false, error: "Please add your name." };
  if (!isEmail(email)) return { ok: false, error: "Please add your email so I can tell you when it's printing." };
  const contact = discord ? `${email} · Discord ${discord}` : email;
  const itemId = line(value.itemId, 40);
  const item = itemId ? (catalog.items ?? []).find((entry) => entry.id === itemId && entry.published) : null;
  if (itemId && !item) return { ok: false, error: "That item is no longer listed." };
  const quantity = Math.min(Math.max(Math.round(Number(value.quantity) || 1), 1), 100);
  const message = text(value.message, 3000);
  if (!item && !message) return { ok: false, error: "Tell me a little about what you'd like printed." };
  const id = `${now.toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${crypto.randomUUID().slice(0, 6)}`;
  // A priced item that can still be made gets its total now, so it can be paid straight away.
  const amount =
    item && item.price !== null && item.status !== "sold-out"
      ? roundMoney(item.price * quantity + (catalog.settings?.shippingFee ?? 0))
      : null;
  return {
    ok: true,
    order: {
      id,
      number: orderNumber(),
      payToken: randomToken(),
      createdAt: now.toISOString(),
      status: "new",
      amount,
      currency: catalog.settings?.currency || "USD",
      paid: null,
      name,
      contact,
      email,
      discord,
      emails: {},
      itemId: item?.id ?? null,
      itemTitle: item?.title ?? null,
      quantity,
      color: line(value.color, 40),
      message,
    },
  };
}

export function isEmail(value) {
  return typeof value === "string" && value.length <= 200 && /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/i.test(value);
}

export const roundMoney = (value) => Math.round(value * 100) / 100;

// What buyers and PayPal see: "AP-" and six letters/digits that can't be misread (no 0/O, 1/I/L).
const NUMBER_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export function orderNumber(bytes = crypto.getRandomValues(new Uint8Array(6))) {
  return `AP-${[...bytes].map((byte) => NUMBER_ALPHABET[byte % NUMBER_ALPHABET.length]).join("")}`;
}

function randomToken() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function payPath(order) {
  return `/pay/${order.id}?t=${order.payToken}`;
}

// What the pay page may show: no contact details, no private note.
export function publicOrder(order) {
  return {
    id: order.id,
    number: order.number,
    itemTitle: order.itemTitle,
    quantity: order.quantity,
    color: order.color,
    amount: order.amount ?? null,
    currency: order.currency || "USD",
    paid: Boolean(order.paid),
    paidVia: order.paid?.via ?? null,
    // Ko-fi payments that didn't cover the total yet.
    paidSoFar: (order.payments ?? []).reduce((sum, p) => sum + Number(p.amount || 0), 0) || null,
    paidAt: order.paid?.at ?? null,
    status: ["printing", "shipped", "received", "claim", "done", "retired"].includes(order.status) ? order.status : "open",
  };
}

export function orderKey(order) {
  return `orders/${order.id}.json`;
}

// A Discord webhook body. allowed_mentions stops a buyer's text from pinging anyone.
export function orderWebhookBody(order, settings, origin) {
  const lines = [
    `**New print request ${order.number ?? ""}** from ${order.name}`,
    `Contact: ${order.contact}`,
    order.itemTitle ? `Item: ${order.itemTitle} x${order.quantity}${order.color ? ` (${order.color})` : ""}` : "Custom request",
    order.amount !== null && order.amount !== undefined ? `Total: ${order.amount} ${order.currency} (waiting for PayPal)` : "",
    order.message ? `> ${order.message.slice(0, 900).replace(/\n/g, "\n> ")}` : "",
    `${origin}/admin#orders`,
  ].filter(Boolean);
  return { username: settings?.name || "Print shop", content: lines.join("\n").slice(0, 1900), allowed_mentions: { parse: [] } };
}

// Parses "bytes=a-b" for one range. Returns null for a header we can't serve as one range.
export function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? "").trim());
  if (!match || (match[1] === "" && match[2] === "")) return null;
  if (match[1] === "") {
    const suffix = Math.min(Number(match[2]), size);
    return suffix > 0 ? { offset: size - suffix, length: suffix } : null;
  }
  const start = Number(match[1]);
  const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (start >= size || end < start) return null;
  return { offset: start, length: end - start + 1 };
}

export function paidWebhookBody(order, settings, origin) {
  const lines = [
    `**Paid: ${order.number}** ${order.amount} ${order.currency} via ${order.paid?.via === "kofi" ? "Ko-fi" : "PayPal"}`,
    order.itemTitle ? `${order.itemTitle} x${order.quantity}${order.color ? ` (${order.color})` : ""}` : "Custom request",
    `From ${order.name} (${order.contact})`,
    order.paid?.shipTo ? `Ship to: ${order.paid.shipTo}` : "",
    `${origin}/admin#orders`,
  ].filter(Boolean);
  return { username: settings?.name || "Print shop", content: lines.join("\n").slice(0, 1900), allowed_mentions: { parse: [] } };
}
