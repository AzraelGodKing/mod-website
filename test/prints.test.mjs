import assert from "node:assert/strict";
import test from "node:test";
import { handleRequest } from "../prints/src/index.ts";
import {
  cleanCatalog,
  cleanItem,
  isMediaKey,
  mediaKey,
  orderWebhookBody,
  parseOrder,
  parseRange,
  publicCatalog,
  slugify,
  usedMediaKeys,
} from "../prints/src/catalog.mjs";

// Enough of R2 for the Worker: put/get/head/list/delete and multipart uploads.
function fakeR2() {
  const store = new Map();
  const uploads = new Map();
  const toBytes = async (value) => {
    if (value === null || value === undefined) return new Uint8Array();
    if (typeof value === "string") return new TextEncoder().encode(value);
    if (value instanceof Uint8Array) return value;
    return new Uint8Array(await new Response(value).arrayBuffer());
  };
  const objectFor = (key, entry, range) => {
    const bytes = range ? entry.bytes.slice(range.offset, range.offset + range.length) : entry.bytes;
    return {
      key,
      size: entry.bytes.byteLength,
      httpEtag: `"${key.length}-${entry.bytes.byteLength}"`,
      httpMetadata: entry.httpMetadata ?? {},
      uploaded: entry.uploaded,
      body: new Response(bytes).body,
      text: async () => new TextDecoder().decode(bytes),
    };
  };
  return {
    store,
    async put(key, value, options = {}) {
      const bytes = await toBytes(value);
      store.set(key, { bytes, httpMetadata: options.httpMetadata, customMetadata: options.customMetadata, uploaded: new Date() });
      return { size: bytes.byteLength };
    },
    async get(key, options = {}) {
      const entry = store.get(key);
      return entry ? objectFor(key, entry, options.range) : null;
    },
    async head(key) {
      const entry = store.get(key);
      return entry ? objectFor(key, entry) : null;
    },
    async delete(keys) {
      for (const key of [keys].flat()) store.delete(key);
    },
    async list({ prefix = "" } = {}) {
      const objects = [...store.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, entry]) => ({ key, size: entry.bytes.byteLength, uploaded: entry.uploaded, customMetadata: entry.customMetadata ?? {} }));
      return { objects, truncated: false };
    },
    async createMultipartUpload(key, options) {
      const uploadId = `up-${uploads.size + 1}`;
      uploads.set(uploadId, { key, options, parts: new Map() });
      return { uploadId, key };
    },
    resumeMultipartUpload(key, uploadId) {
      const upload = uploads.get(uploadId);
      return {
        async uploadPart(number, value) {
          upload.parts.set(number, await toBytes(value));
          return { partNumber: number, etag: `etag-${number}` };
        },
        async complete(parts) {
          const chunks = parts.sort((a, b) => a.partNumber - b.partNumber).map((part) => upload.parts.get(part.partNumber));
          const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
          const bytes = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
          }
          store.set(key, { bytes, httpMetadata: upload.options?.httpMetadata, uploaded: new Date() });
          uploads.delete(uploadId);
          return { size: total };
        },
        async abort() {
          uploads.delete(uploadId);
        },
      };
    },
  };
}

const assets = { fetch: async () => new Response("<html><title>x</title></html>", { headers: { "content-type": "text/html" } }) };
const env = (extra = {}) => ({ PRINTS: fakeR2(), ASSETS: assets, ADMIN_TOKEN: "admin-secret", ...extra });
const auth = { authorization: "Bearer admin-secret" };

function call(e, path, { method = "GET", headers = {}, body } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    if (typeof body === "string" || body instanceof Uint8Array || body instanceof FormData) init.body = body;
    else {
      init.body = JSON.stringify(body);
      init.headers["content-type"] = "application/json";
    }
  }
  return handleRequest(new Request(`https://prints.test${path}`, init), e);
}

test("slugs and media keys are safe to put in a URL", () => {
  assert.equal(slugify("  Dragon Égg — Silk Gold! "), "dragon-egg-silk-gold");
  const key = mediaKey("My Benchy (final).MOV", new Date("2026-12-28T00:00:00Z"), "abcd1234");
  assert.equal(key, "media/2026-12/abcd1234-my-benchy-final.mov");
  assert.ok(isMediaKey(key));
  assert.ok(!isMediaKey("media/2026-12/../catalog.json"));
  assert.ok(!isMediaKey("orders/x.json"));
});

test("items are cleaned, unpublished ones stay out of the shop, slugs are unique", () => {
  const result = cleanCatalog({
    settings: { name: "  Test Shop ", currency: "eur", contactEmail: "not an email" },
    items: [
      { title: "Vase", price: "$12.50", colors: "Black, Gold, Black", published: true, media: [{ key: "media/2026-12/a-v.jpg" }, { key: "../bad" }] },
      { title: "Vase", published: true },
      { title: "Secret", published: false },
    ],
  });
  assert.equal(result.ok, true);
  const { catalog } = result;
  assert.equal(catalog.settings.name, "Test Shop");
  assert.equal(catalog.settings.currency, "EUR");
  assert.equal(catalog.settings.contactEmail, "");
  assert.deepEqual(catalog.items[0].colors, ["Black", "Gold"]);
  assert.equal(catalog.items[0].price, 12.5);
  assert.equal(catalog.items[0].media.length, 1);
  assert.deepEqual(catalog.items.map((item) => item.slug), ["vase", "vase-2", "secret"]);
  assert.deepEqual(publicCatalog(catalog).items.map((item) => item.title), ["Vase", "Vase"]);
  assert.equal(cleanItem({ title: "  " }).ok, false);
});

test("video entries keep their poster and time-lapse flag", () => {
  const { item } = cleanItem({
    title: "Benchy",
    media: [{ key: "media/2026-12/a-b.mp4", type: "video", poster: "media/2026-12/a-b-poster.jpg", duration: 42.123, timelapse: false }],
  });
  assert.deepEqual(item.media[0], {
    key: "media/2026-12/a-b.mp4",
    type: "video",
    alt: "",
    poster: "media/2026-12/a-b-poster.jpg",
    timelapse: false,
    duration: 42.1,
  });
  assert.ok(usedMediaKeys({ items: [item] }).has("media/2026-12/a-b-poster.jpg"));
});

test("order requests need a name, a contact and something to print", () => {
  const catalog = cleanCatalog({ items: [{ id: "item-0001", title: "Vase", published: true }] }).catalog;
  assert.equal(parseOrder({ name: "Kat", contact: "" }, catalog).ok, false);
  assert.equal(parseOrder({ name: "Kat", contact: "kat@example.com" }, catalog).ok, false);
  assert.equal(parseOrder({ name: "Kat", email: "not-an-email", message: "hi" }, catalog).ok, false);
  assert.equal(parseOrder({ name: "Kat", contact: "kat@example.com", itemId: "gone" }, catalog).ok, false);
  assert.equal(parseOrder({ name: "Bot", contact: "b@example.com", message: "hi", website: "spam.example" }, catalog).spam, true);
  const ok = parseOrder({ name: "Kat", contact: "kat@example.com", discord: "kat#1234", itemId: "item-0001", quantity: "500", color: "Gold" }, catalog);
  assert.equal(ok.ok, true);
  assert.equal(ok.order.quantity, 100);
  assert.equal(ok.order.itemTitle, "Vase");
  assert.match(ok.order.id, /^\d{14}-[a-f0-9]{6}$/);
  const hook = orderWebhookBody({ ...ok.order, message: "@everyone hi" }, catalog.settings, "https://prints.test");
  assert.deepEqual(hook.allowed_mentions, { parse: [] });
});

test("byte ranges for video seeking", () => {
  assert.deepEqual(parseRange("bytes=0-", 100), { offset: 0, length: 100 });
  assert.deepEqual(parseRange("bytes=10-19", 100), { offset: 10, length: 10 });
  assert.deepEqual(parseRange("bytes=-10", 100), { offset: 90, length: 10 });
  assert.deepEqual(parseRange("bytes=90-500", 100), { offset: 90, length: 10 });
  assert.equal(parseRange("bytes=100-", 100), null);
  assert.equal(parseRange("bytes=0-1,5-6", 100), null);
});

test("admin routes need the password; the login cookie works", async () => {
  const e = env();
  assert.equal((await call(e, "/api/admin/catalog")).status, 401);
  assert.equal((await call(e, "/api/admin/login", { method: "POST", body: { token: "nope" } })).status, 401);
  const login = await call(e, "/api/admin/login", { method: "POST", body: { token: "admin-secret" } });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.ok(!cookie.includes("admin-secret"));
  assert.equal((await call(e, "/api/admin/catalog", { headers: { cookie } })).status, 200);
  assert.equal((await call(env({ ADMIN_TOKEN: "" }), "/api/admin/catalog", { headers: auth })).status, 401);
});

test("save, upload, serve with ranges, order, and clean up", async () => {
  const e = env();
  // Upload a photo in one go.
  const photo = await call(e, "/api/admin/upload?name=vase.jpg", { method: "PUT", headers: { ...auth, "content-type": "image/jpeg" }, body: new Uint8Array(1000).fill(7) });
  assert.equal(photo.status, 200);
  const { key: photoKey } = await photo.json();
  assert.ok(isMediaKey(photoKey));
  assert.equal((await call(e, "/api/admin/upload?name=x.exe", { method: "PUT", headers: { ...auth, "content-type": "application/x-msdownload" }, body: "x" })).status, 415);

  // A video in two parts.
  const start = await (await call(e, "/api/admin/upload/start", { method: "POST", headers: auth, body: { name: "lapse.mp4", type: "video/mp4", size: 20 } })).json();
  const parts = [];
  for (const [n, fill] of [[1, 1], [2, 2]]) {
    const q = `key=${encodeURIComponent(start.key)}&uploadId=${start.uploadId}&part=${n}`;
    parts.push(await (await call(e, `/api/admin/upload/part?${q}`, { method: "PUT", headers: auth, body: new Uint8Array(10).fill(fill) })).json());
  }
  const done = await call(e, "/api/admin/upload/complete", { method: "POST", headers: auth, body: { key: start.key, uploadId: start.uploadId, parts } });
  assert.equal((await done.json()).size, 20);

  // Save the catalog, then a stale save is refused.
  const items = [{ id: "vase-0001", title: "Vase", published: true, media: [{ key: photoKey }, { key: start.key, type: "video" }] }];
  const saved = await (await call(e, "/api/admin/catalog", { method: "PUT", headers: auth, body: { items } })).json();
  assert.ok(saved.updatedAt);
  const stale = await call(e, "/api/admin/catalog", { method: "PUT", headers: auth, body: { items, baseUpdatedAt: "2020-01-01T00:00:00.000Z" } });
  assert.equal(stale.status, 409);

  // The shop sees it; the video seeks.
  const shop = await (await call(e, "/api/shop")).json();
  assert.equal(shop.items[0].media.length, 2);
  const ranged = await call(e, `/${start.key}`, { headers: { range: "bytes=8-11" } });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get("content-range"), "bytes 8-11/20");
  assert.deepEqual([...new Uint8Array(await ranged.arrayBuffer())], [1, 1, 2, 2]);
  assert.equal((await call(e, "/media/2026-12/missing.jpg")).status, 404);

  // An order lands in orders/ and the admin can mark it.
  const order = await call(e, "/api/order", { method: "POST", body: { name: "Kat", contact: "kat@example.com", itemId: "vase-0001" } });
  assert.equal(order.status, 200);
  const { id } = await order.json();
  const list = await (await call(e, "/api/admin/orders", { headers: auth })).json();
  assert.equal(list.orders[0].itemTitle, "Vase");
  const marked = await (await call(e, `/api/admin/orders/${id}`, { method: "PATCH", headers: auth, body: { status: "replied", note: "Quoted $15" } })).json();
  assert.equal(marked.status, "replied");

  // A spare file older than a day is removed; used ones stay.
  e.PRINTS.store.set("media/2026-01/old-spare.jpg", { bytes: new Uint8Array(5), uploaded: new Date("2026-01-01") });
  const cleanup = await (await call(e, "/api/admin/media/cleanup", { method: "POST", headers: auth })).json();
  assert.equal(cleanup.removed, 1);
  assert.ok(e.PRINTS.store.has(photoKey));
});

test("orders are refused while the shop is paused", async () => {
  const e = env();
  await call(e, "/api/admin/catalog", { method: "PUT", headers: auth, body: { settings: { acceptingOrders: false }, items: [] } });
  const order = await call(e, "/api/order", { method: "POST", body: { name: "Kat", contact: "k@example.com", message: "a dragon" } });
  assert.equal(order.status, 403);
});

// ---- PayPal ---------------------------------------------------------------------------

import { orderNumber, publicOrder } from "../prints/src/catalog.mjs";
import { paypalOrderBody, readCapture } from "../prints/src/paypal.mjs";

// A fake PayPal API on globalThis.fetch: token, create, capture (paying what was asked unless told otherwise).
function fakePaypal({ payAmount } = {}) {
  const calls = [];
  const created = new Map();
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    calls.push({ href, init });
    if (href.endsWith("/v1/oauth2/token")) return Response.json({ access_token: "tok", expires_in: 32400 });
    if (href.endsWith("/v2/checkout/orders")) {
      const body = JSON.parse(init.body);
      const id = `PP${created.size + 1}`;
      created.set(id, body);
      return Response.json({ id, status: "CREATED" }, { status: 201 });
    }
    const capture = /\/v2\/checkout\/orders\/([^/]+)\/capture$/.exec(href);
    if (capture) {
      const unit = created.get(capture[1]).purchase_units[0];
      return Response.json({
        id: capture[1],
        status: "COMPLETED",
        payer: { email_address: "buyer@example.com", name: { given_name: "Kat", surname: "R" } },
        purchase_units: [
          {
            shipping: { name: { full_name: "Kat R" }, address: { address_line_1: "1 Main St", admin_area_2: "Town", admin_area_1: "NY", postal_code: "10001", country_code: "US" } },
            payments: { captures: [{ id: "CAP1", status: "COMPLETED", amount: { currency_code: unit.amount.currency_code, value: payAmount ?? unit.amount.value }, create_time: "2026-12-28T20:00:00Z" }] },
          },
        ],
      }, { status: 201 });
    }
    return new Response("{}", { status: 404 });
  };
  return { calls, created, restore: () => (globalThis.fetch = real) };
}

const paypalEnv = (extra = {}) => env({ PAYPAL_CLIENT_ID: "client-id", PAYPAL_CLIENT_SECRET: "secret", PAYPAL_ENV: "sandbox", ...extra });

async function shopWithVase(e, settings = {}) {
  const items = [{ id: "vase-0001", title: "Vase", price: 12.5, published: true }];
  await call(e, "/api/admin/catalog", { method: "PUT", headers: auth, body: { items, settings: { shippingFee: 5, ...settings } } });
}

test("order numbers are short and unambiguous", () => {
  assert.match(orderNumber(), /^AP-[2-9A-HJKMNP-Z]{6}$/);
  assert.equal(orderNumber(new Uint8Array([0, 1, 2, 3, 4, 5])), "AP-234567");
});

test("the PayPal order carries the order number and adds up", () => {
  const body = paypalOrderBody({ id: "x", number: "AP-ABCDEF", itemId: "i", itemTitle: "Vase", quantity: 3, amount: 42.5, currency: "USD", color: "Gold" }, { shippingFee: 5, name: "Shop" });
  const unit = body.purchase_units[0];
  assert.equal(unit.invoice_id, "AP-ABCDEF");
  assert.match(unit.description, /^AP-ABCDEF · Vase \(Gold\)/);
  assert.equal(unit.amount.value, "42.50");
  assert.equal(unit.amount.breakdown.item_total.value, "37.50");
  assert.equal(unit.amount.breakdown.shipping.value, "5.00");
  assert.deepEqual([unit.items[0].quantity, unit.items[0].unit_amount.value], ["3", "12.50"]);
  // A total that doesn't split evenly goes as one line, so PayPal's sum check still passes.
  const odd = paypalOrderBody({ id: "x", number: "AP-2", itemId: null, quantity: 1, amount: 10, currency: "USD" }, {});
  assert.equal(odd.purchase_units[0].items[0].unit_amount.value, "10.00");
  assert.equal(readCapture({ status: "COMPLETED", purchase_units: [{ payments: { captures: [{ status: "COMPLETED", amount: { currency_code: "USD", value: "1.00" } }] } }] }, { amount: 10, currency: "USD" }).ok, false);
});

test("with no way to pay switched on, a priced item is a plain request", async () => {
  const e = env();
  await shopWithVase(e, { kofiCheckout: false });
  const body = await (await call(e, "/api/order", { method: "POST", body: { name: "Kat", contact: "k@example.com", itemId: "vase-0001" } })).json();
  assert.equal(body.payUrl, null);
  assert.match(body.number, /^AP-/);
  assert.equal((await (await call(e, "/api/shop")).json()).checkout, false);
});

test("pay for a priced item with PayPal: server sets the amount, order is marked paid", async () => {
  const e = paypalEnv();
  const paypal = fakePaypal();
  try {
    await shopWithVase(e);
    assert.equal((await (await call(e, "/api/shop")).json()).checkout, true);
    const placed = await (await call(e, "/api/order", { method: "POST", body: { name: "Kat", contact: "k@example.com", itemId: "vase-0001", quantity: 2 } })).json();
    assert.match(placed.payUrl, /^\/pay\/\d{14}-[a-f0-9]{6}\?t=[a-f0-9]{32}$/);
    const [path, query] = placed.payUrl.slice("/pay/".length).split("?t=");
    // The link needs its token.
    assert.equal((await call(e, `/api/pay/${path}?t=wrong`)).status, 404);
    const view = await (await call(e, `/api/pay/${path}?t=${query}`)).json();
    assert.equal(view.order.amount, 30);
    assert.equal(view.order.number, placed.number);
    assert.equal(view.paypal.clientId, "client-id");
    assert.equal(JSON.stringify(view).includes("k@example.com"), false);

    const { id } = await (await call(e, `/api/pay/${path}/create`, { method: "POST", body: { t: query, amount: 0.01 } })).json();
    const sent = paypal.created.get(id).purchase_units[0];
    assert.equal(sent.invoice_id, placed.number);
    assert.equal(sent.amount.value, "30.00");
    assert.ok(paypal.calls.some((c) => c.href.startsWith("https://api-m.sandbox.paypal.com/")));

    assert.equal((await call(e, `/api/pay/${path}/capture`, { method: "POST", body: { t: query, paypalOrderId: "PP999" } })).status, 400);
    const captured = await (await call(e, `/api/pay/${path}/capture`, { method: "POST", body: { t: query, paypalOrderId: id } })).json();
    assert.equal(captured.order.paid, true);
    const stored = (await (await call(e, "/api/admin/orders", { headers: auth })).json()).orders[0];
    assert.equal(stored.paid.captureId, "CAP1");
    assert.equal(stored.paid.shipTo, "Kat R, 1 Main St, Town NY 10001, US");
    assert.equal(stored.status, "new");
    // Paid is final: no second payment, no new price.
    assert.equal((await call(e, `/api/pay/${path}/create`, { method: "POST", body: { t: query } })).status, 409);
    const patched = await (await call(e, `/api/admin/orders/${path}`, { method: "PATCH", headers: auth, body: { amount: "1" } })).json();
    assert.equal(patched.amount, 30);
  } finally {
    paypal.restore();
  }
});

test("a capture for the wrong amount is not marked paid", async () => {
  const e = paypalEnv();
  const paypal = fakePaypal({ payAmount: "1.00" });
  try {
    await shopWithVase(e);
    const placed = await (await call(e, "/api/order", { method: "POST", body: { name: "Kat", contact: "k@example.com", itemId: "vase-0001" } })).json();
    const [path, query] = placed.payUrl.slice("/pay/".length).split("?t=");
    const { id } = await (await call(e, `/api/pay/${path}/create`, { method: "POST", body: { t: query } })).json();
    assert.equal((await call(e, `/api/pay/${path}/capture`, { method: "POST", body: { t: query, paypalOrderId: id } })).status, 402);
    assert.equal(publicOrder((await (await call(e, "/api/admin/orders", { headers: auth })).json()).orders[0]).paid, false);
  } finally {
    paypal.restore();
  }
});

test("a custom request can be paid once a price is quoted", async () => {
  const e = paypalEnv();
  const paypal = fakePaypal();
  try {
    await shopWithVase(e);
    const placed = await (await call(e, "/api/order", { method: "POST", body: { name: "Kat", contact: "k@example.com", message: "A dragon please" } })).json();
    assert.equal(placed.payUrl, null);
    const order = (await (await call(e, "/api/admin/orders", { headers: auth })).json()).orders[0];
    assert.equal((await call(e, `/api/pay/${order.id}/create`, { method: "POST", body: { t: order.payToken } })).status, 409);
    await call(e, `/api/admin/orders/${order.id}`, { method: "PATCH", headers: auth, body: { amount: "45" } });
    const { id } = await (await call(e, `/api/pay/${order.id}/create`, { method: "POST", body: { t: order.payToken } })).json();
    const sent = paypal.created.get(id).purchase_units[0];
    assert.equal(sent.amount.value, "45.00");
    assert.equal(sent.amount.breakdown.shipping.value, "0.00");
    assert.equal(sent.invoice_id, order.number);
  } finally {
    paypal.restore();
  }
});

// ---- Emails ---------------------------------------------------------------------------

import { statusEmail } from "../prints/src/email.mjs";

function fakeResend() {
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === "https://api.resend.com/emails") {
      sent.push({ headers: init.headers, body: JSON.parse(init.body) });
      return Response.json({ id: `re_${sent.length}` });
    }
    return real(url, init);
  };
  return { sent, restore: () => (globalThis.fetch = real) };
}

test("switching to Printing emails the buyer once; Shipped carries tracking", async () => {
  const e = env({ RESEND_API_KEY: "re_key", PRINTS_EMAIL_FROM: "Shop <orders@shop.test>" });
  const mail = fakeResend();
  try {
    await shopWithVase(e, { contactEmail: "me@shop.test" });
    await call(e, "/api/order", { method: "POST", body: { name: "Kat Smith", email: "Kat@Example.com", discord: "katr", itemId: "vase-0001", quantity: 2 } });
    const order = (await (await call(e, "/api/admin/orders", { headers: auth })).json()).orders[0];
    assert.equal(order.email, "kat@example.com");
    assert.equal(order.contact, "kat@example.com · Discord katr");
    const patch = (body) => call(e, `/api/admin/orders/${order.id}`, { method: "PATCH", headers: auth, body }).then((r) => r.json());

    await patch({ status: "replied" });
    assert.equal(mail.sent.length, 0);
    const printing = await patch({ status: "printing" });
    assert.equal(mail.sent.length, 1);
    assert.deepEqual(mail.sent[0].body.to, ["kat@example.com"]);
    assert.equal(mail.sent[0].body.from, "Shop <orders@shop.test>");
    assert.equal(mail.sent[0].body.reply_to, "me@shop.test");
    assert.equal(mail.sent[0].body.subject, `Your order ${order.number} is printing`);
    assert.match(mail.sent[0].body.text, /Hi Kat,\nGood news: Vase × 2 is on the printer now\./);
    assert.ok(printing.emails.printing.at);
    // Saving a note, or flipping back and forth, doesn't email again.
    await patch({ note: "quoted" });
    await patch({ status: "replied" });
    await patch({ status: "printing" });
    assert.equal(mail.sent.length, 1);
    await patch({ resendEmail: "printing" });
    assert.equal(mail.sent.length, 2);

    await patch({ trackingNote: "USPS 9400 1000 0000 0000 0000 00" });
    await patch({ status: "shipped" });
    assert.equal(mail.sent.length, 3);
    assert.match(mail.sent[2].body.text, /Tracking: USPS 9400/);
  } finally {
    mail.restore();
  }
});

test("without email set up the switch still saves and says so", async () => {
  const e = env();
  await shopWithVase(e);
  await call(e, "/api/order", { method: "POST", body: { name: "Kat", email: "kat@example.com", itemId: "vase-0001" } });
  const order = (await (await call(e, "/api/admin/orders", { headers: auth })).json()).orders[0];
  const result = await (await call(e, `/api/admin/orders/${order.id}`, { method: "PATCH", headers: auth, body: { status: "printing" } })).json();
  assert.equal(result.status, "printing");
  assert.match(result.emailError, /isn't set up/);
});

test("email text is escaped in HTML", () => {
  const { html } = statusEmail("printing", { number: "AP-2", name: "<b>x</b>", itemTitle: "Vase <script>", quantity: 1 }, { name: "Shop & Co" }, "https://prints.test");
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("Shop &amp; Co"));
});

// ---- Email limits and queue -------------------------------------------------------------

import { runQueue } from "../prints/src/index.ts";
import { rollUsage, upgradeNotice } from "../prints/src/email.mjs";

test("past the daily limit emails wait, then go out the next day; Discord hears once", async () => {
  const e = env({ RESEND_API_KEY: "k", PRINTS_EMAIL_FROM: "Shop <o@shop.test>", PRINTS_EMAIL_DAILY_LIMIT: "2", PRINTS_ORDER_WEBHOOK: "https://discord.test/hook" });
  const sent = [];
  const pings = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url) === "https://api.resend.com/emails") {
      sent.push(JSON.parse(init.body));
      return Response.json({ id: `re_${sent.length}` });
    }
    if (String(url) === "https://discord.test/hook") {
      pings.push(JSON.parse(init.body).content);
      return new Response(null, { status: 204 });
    }
    return real(url, init);
  };
  try {
    await shopWithVase(e);
    const ids = [];
    for (const n of [1, 2, 3, 4]) {
      await call(e, "/api/order", { method: "POST", body: { name: `Buyer ${n}`, email: `b${n}@example.com`, itemId: "vase-0001" } });
    }
    const orders = (await (await call(e, "/api/admin/orders", { headers: auth })).json()).orders;
    pings.length = 0; // the new-order pings
    for (const order of orders) {
      const r = await (await call(e, `/api/admin/orders/${order.id}`, { method: "PATCH", headers: auth, body: { status: "printing" } })).json();
      ids.push(r);
    }
    assert.equal(sent.length, 2);
    assert.ok(ids[2].emails.printing.queuedAt);
    assert.ok(ids[2].emails.printing.resumesAt.endsWith("T00:00:00.000Z"));
    assert.equal(pings.length, 1, "one Discord note for the day, not one per email");
    assert.match(pings[0], /Upgrade to a paid Resend plan/);
    assert.match(pings[0], /1 email is waiting/);

    const status = (await (await call(e, "/api/admin/catalog", { headers: auth })).json()).email;
    assert.equal(status.queued, 2);
    assert.equal(status.today, 2);
    assert.match(status.notice.text, /sent 2 emails this month/);

    // Same day: nothing moves.
    assert.deepEqual(await runQueue(e, new Date()), { sent: 0, left: 2 });
    // Tomorrow: both go out, oldest first, and the orders say so.
    const tomorrow = new Date(Date.now() + 86_400_000);
    assert.deepEqual(await runQueue(e, tomorrow), { sent: 2, left: 0 });
    assert.deepEqual(sent.slice(2).map((m) => m.to[0]), [ids[2].email, ids[3].email]);
    const after = (await (await call(e, "/api/admin/orders", { headers: auth })).json()).orders.find((o) => o.id === ids[2].id);
    assert.ok(after.emails.printing.at);
  } finally {
    globalThis.fetch = real;
  }
});

test("a quota error from Resend queues the email instead of losing it", async () => {
  const e = env({ RESEND_API_KEY: "k", PRINTS_EMAIL_FROM: "Shop <o@shop.test>" });
  const real = globalThis.fetch;
  globalThis.fetch = async (url) =>
    String(url) === "https://api.resend.com/emails"
      ? Response.json({ name: "daily_quota_exceeded", message: "You have reached your daily email sending quota." }, { status: 429 })
      : new Response(null, { status: 204 });
  try {
    await shopWithVase(e);
    await call(e, "/api/order", { method: "POST", body: { name: "Kat", email: "kat@example.com", itemId: "vase-0001" } });
    const order = (await (await call(e, "/api/admin/orders", { headers: auth })).json()).orders[0];
    const result = await (await call(e, `/api/admin/orders/${order.id}`, { method: "PATCH", headers: auth, body: { status: "printing" } })).json();
    assert.equal(result.emailError, undefined);
    assert.ok(result.emails.printing.queuedAt);
  } finally {
    globalThis.fetch = real;
  }
});

test("usage rolls over by day and month, and the upgrade note starts at 80% of the month", () => {
  const usage = rollUsage({ day: "2026-11-30", dayCount: 99, month: "2026-11", monthCount: 2500, months: {} }, new Date("2026-12-01T05:00:00Z"));
  assert.deepEqual([usage.dayCount, usage.monthCount, usage.months["2026-11"]], [0, 0, 2500]);
  const limits = { daily: 100, monthly: 3000, provider: "resend" };
  assert.equal(upgradeNotice({ dayCount: 10, monthCount: 100 }, limits), null);
  assert.equal(upgradeNotice({ dayCount: 10, monthCount: 2400 }, limits).level, "near");
  assert.equal(upgradeNotice({ dayCount: 100, monthCount: 2400 }, limits, 3).level, "limit");
  assert.equal(upgradeNotice({ dayCount: 100, monthCount: 2400 }, { ...limits, provider: "cloudflare" }, 3), null);
});

// ---- Ko-fi --------------------------------------------------------------------------------

import { applyKofiPayment, findOrderNumber, kofiPayload, kofiWebhookBody } from "../prints/src/kofi.mjs";

const kofiBody = (payload) => `data=${encodeURIComponent(JSON.stringify({ verification_token: "t", type: "Donation", currency: "USD", timestamp: "2026-12-28T21:00:00Z", ...payload }))}`;

async function kofiOrder(e, extra = {}) {
  const placed = await (await call(e, "/api/order", { method: "POST", body: { name: "Kat", email: "kat@example.com", itemId: "vase-0001", quantity: 2, ...extra } })).json();
  return placed;
}

test("order numbers are found in a Ko-fi message however they're typed", () => {
  assert.equal(findOrderNumber("thanks! order ap-7kq4mx :)"), "AP-7KQ4MX");
  assert.equal(findOrderNumber("AP7KQ4MX"), "AP-7KQ4MX");
  assert.equal(findOrderNumber("no number here"), null);
  assert.equal(kofiPayload("data=%7B%22a%22%3A1%7D").a, 1);
});

test("Ko-fi is the default checkout: the pay page shows the Ko-fi steps", async () => {
  const e = env();
  await shopWithVase(e);
  assert.equal((await (await call(e, "/api/shop")).json()).checkout, true);
  const placed = await kofiOrder(e);
  assert.ok(placed.payUrl);
  const [path, query] = placed.payUrl.slice("/pay/".length).split("?t=");
  const view = await (await call(e, `/api/pay/${path}?t=${query}`)).json();
  assert.deepEqual(view.kofi, { url: "https://ko-fi.com/azraelgodking" });
  assert.equal(view.paypal, null);
  assert.equal(view.order.amount, 30);
});

test("a Ko-fi payment naming the order pays it, once", async () => {
  const e = env();
  await shopWithVase(e);
  const placed = await kofiOrder(e);
  const payload = kofiPayload(kofiBody({ kofi_transaction_id: "tx-1", message: `for ${placed.number.toLowerCase()}`, amount: "30.00", from_name: "Kat", email: "other@example.com", shipping: { full_name: "Kat R", street_address: "1 Main St", city: "Town", state_or_province: "NY", postal_code: "10001", country: "United States" } }));
  const result = await applyKofiPayment(e.PRINTS, payload);
  assert.equal(result.matched, true);
  assert.equal(result.paid, true);
  assert.equal(result.order.paid.via, "kofi");
  assert.equal(result.order.paid.shipTo, "Kat R, 1 Main St, Town NY 10001, United States");
  assert.match(kofiWebhookBody(result, "Shop").content, /Paid: AP-.* 30\.00 USD via Ko-fi/);
  const again = await applyKofiPayment(e.PRINTS, payload);
  assert.equal(again.repeat, true);
  const [path, query] = placed.payUrl.slice("/pay/".length).split("?t=");
  const view = await (await call(e, `/api/pay/${path}?t=${query}`)).json();
  assert.equal(view.order.paid, true);
  assert.equal(view.order.paidVia, "kofi");
});

test("no number: the order's email paying the exact total still matches; anything else is a donation", async () => {
  const e = env();
  await shopWithVase(e);
  await kofiOrder(e);
  assert.equal((await applyKofiPayment(e.PRINTS, kofiPayload(kofiBody({ kofi_transaction_id: "tx-2", message: "love your stuff", amount: "5.00", email: "kat@example.com" })))).matched, false);
  assert.equal((await applyKofiPayment(e.PRINTS, kofiPayload(kofiBody({ kofi_transaction_id: "tx-3", message: "", amount: "30.00", email: "someone@example.com" })))).matched, false);
  const byEmail = await applyKofiPayment(e.PRINTS, kofiPayload(kofiBody({ kofi_transaction_id: "tx-4", message: "", amount: "30.00", email: "KAT@example.com" })));
  assert.equal(byEmail.paid, true);
  assert.equal(byEmail.order.paid.matchedBy, "email");
});

test("paying less than the total is recorded but doesn't mark the order paid; topping up does", async () => {
  const e = env();
  await shopWithVase(e);
  const placed = await kofiOrder(e);
  const part = await applyKofiPayment(e.PRINTS, kofiPayload(kofiBody({ kofi_transaction_id: "tx-5", message: placed.number, amount: "20.00" })));
  assert.equal(part.paid, false);
  assert.equal(part.short, 10);
  assert.match(kofiWebhookBody(part, "Shop").content, /doesn't cover it.*10\.00 USD short/);
  const rest = await applyKofiPayment(e.PRINTS, kofiPayload(kofiBody({ kofi_transaction_id: "tx-6", message: placed.number, amount: "10.00" })));
  assert.equal(rest.paid, true);
  assert.equal(rest.order.paid.amount, "30.00");
});

// ---- Received, claims, retiring and wiping details -------------------------------------

import { runLifecycle } from "../prints/src/index.ts";
import { dueAction, keepDetailsDays, parseClaim, scrubOrder } from "../prints/src/claims.mjs";

const at = (e, path, now, init = {}) => {
  const options = { method: init.method ?? "GET", headers: { ...(init.headers ?? {}) } };
  if (init.body instanceof FormData) options.body = init.body;
  else if (init.body !== undefined) {
    options.body = JSON.stringify(init.body);
    options.headers["content-type"] = "application/json";
  }
  return handleRequest(new Request(`https://prints.test${path}`, options), e, now);
};
const DAY_MS = 86_400_000;

async function receivedOrder(e, start) {
  await at(e, "/api/admin/catalog", start, { method: "PUT", headers: auth, body: { items: [{ id: "cube-0001", title: "Cube", published: true, price: 10 }] } });
  const { id } = await (await at(e, "/api/order", start, { method: "POST", body: { name: "Kat Lee", email: "kat@example.com", itemId: "cube-0001", message: "blue" } })).json();
  const order = await (await at(e, `/api/admin/orders/${id}`, start, { method: "PATCH", headers: auth, body: { status: "received" } })).json();
  return order;
}

function claimForm(order, { kind = "reprint", message = "It snapped in the box.", photos = 1 } = {}) {
  const form = new FormData();
  form.set("t", order.payToken);
  form.set("kind", kind);
  form.set("message", message);
  for (let i = 0; i < photos; i++) form.append("photo", new File([new Uint8Array([1, 2, 3])], `p${i}.jpg`, { type: "image/jpeg" }));
  return form;
}

test("Received starts a 14-day window; with no claim the order retires, then details are wiped after 90 days", async () => {
  const e = env();
  const start = new Date("2026-12-01T12:00:00Z");
  const order = await receivedOrder(e, start);
  assert.equal(order.status, "received");
  assert.equal(order.retireAt, "2026-12-15T12:00:00.000Z");

  const view = await (await at(e, `/api/pay/${order.id}?t=${order.payToken}`, start)).json();
  assert.equal(view.order.canClaim, true);
  assert.equal(view.order.claimUntil, order.retireAt);

  assert.deepEqual(await runLifecycle(e, new Date("2026-12-10T00:00:00Z")), { retired: 0, scrubbed: 0 });
  assert.deepEqual(await runLifecycle(e, new Date("2026-12-15T13:00:00Z")), { retired: 1, scrubbed: 0 });
  const late = await at(e, `/api/claim/${order.id}`, new Date("2026-12-16T00:00:00Z"), { method: "POST", body: claimForm(order) });
  assert.equal(late.status, 400);

  // 90 days after retiring, the buyer's details go; the sale record stays.
  assert.deepEqual(await runLifecycle(e, new Date("2027-03-14T00:00:00Z")), { retired: 0, scrubbed: 0 });
  assert.deepEqual(await runLifecycle(e, new Date("2027-03-15T13:00:00Z")), { retired: 0, scrubbed: 1 });
  const stored = JSON.parse(new TextDecoder().decode(e.PRINTS.store.get(`orders/${order.id}.json`).bytes));
  assert.equal(stored.name, undefined);
  assert.equal(stored.email, undefined);
  assert.equal(stored.message, undefined);
  assert.equal(stored.number, order.number);
  assert.equal(stored.amount, 10);
  assert.ok(stored.scrubbedAt);
  // Nothing more to do with it.
  assert.deepEqual(await runLifecycle(e, new Date("2028-01-01T00:00:00Z")), { retired: 0, scrubbed: 0 });
});

test("a claim needs a photo, stops the order retiring, and the admin's answer decides what happens", async () => {
  const e = env();
  const start = new Date("2026-12-01T12:00:00Z");
  const order = await receivedOrder(e, start);
  const day2 = new Date(start.getTime() + 2 * DAY_MS);

  const noPhoto = await at(e, `/api/claim/${order.id}`, day2, { method: "POST", body: claimForm(order, { photos: 0 }) });
  assert.equal(noPhoto.status, 400);
  assert.match((await noPhoto.json()).error, /photo/);
  const badToken = claimForm(order);
  badToken.set("t", "nope");
  assert.equal((await at(e, `/api/claim/${order.id}`, day2, { method: "POST", body: badToken })).status, 404);

  const sent = await (await at(e, `/api/claim/${order.id}`, day2, { method: "POST", body: claimForm(order, { photos: 2 }) })).json();
  assert.equal(sent.order.claim.state, "open");
  assert.equal(sent.order.canClaim, false);
  const again = await at(e, `/api/claim/${order.id}`, day2, { method: "POST", body: claimForm(order) });
  assert.equal(again.status, 400);

  // An open claim keeps the order from retiring.
  assert.deepEqual(await runLifecycle(e, new Date(start.getTime() + 20 * DAY_MS)), { retired: 0, scrubbed: 0 });

  const list = await (await at(e, "/api/admin/orders", day2, { headers: auth })).json();
  const photos = list.orders[0].claims[0].photos;
  assert.equal(photos.length, 2);
  const photo = await at(e, `/api/admin/${photos[0]}`, day2, { headers: auth });
  assert.equal(photo.status, 200);
  assert.equal((await at(e, `/api/admin/${photos[0]}`, day2)).status, 401);
  // Not served to the public: the path falls through to the static files, which don't have it.
  assert.notEqual((await at(e, `/${photos[0]}`, day2)).headers.get("content-type"), "image/jpeg");

  // Approving a reprint sends it back to Printing.
  const decided = await (await at(e, `/api/admin/orders/${order.id}`, day2, { method: "PATCH", headers: auth, body: { claimDecision: "reprint", claimReply: "Sorry!" } })).json();
  assert.equal(decided.status, "printing");
  assert.equal(decided.claims[0].state, "approved-reprint");
  assert.equal(decided.retireAt, undefined);

  // Delivered again: a new window, then a refund claim that's declined retires it.
  const again2 = await (await at(e, `/api/admin/orders/${order.id}`, day2, { method: "PATCH", headers: auth, body: { status: "received" } })).json();
  assert.ok(again2.retireAt);
  await at(e, `/api/claim/${order.id}`, day2, { method: "POST", body: claimForm(order, { kind: "refund" }) });
  const declined = await (await at(e, `/api/admin/orders/${order.id}`, day2, { method: "PATCH", headers: auth, body: { claimDecision: "decline" } })).json();
  assert.equal(declined.status, "retired");
  assert.equal(declined.claims.length, 2);

  // Wiping removes the claim photos too.
  assert.deepEqual(await runLifecycle(e, new Date(day2.getTime() + 91 * DAY_MS)), { retired: 0, scrubbed: 1 });
  assert.equal([...e.PRINTS.store.keys()].filter((key) => key.startsWith("claims/")).length, 0);
});

test("claim rules and the keep-details setting", () => {
  const now = new Date("2026-12-02T00:00:00Z");
  const order = { status: "received", retireAt: "2026-12-10T00:00:00Z" };
  const photo = [{ type: "image/jpeg", size: 1000 }];
  assert.equal(parseClaim({ kind: "reprint", message: "Snapped in half" }, photo, order, now).ok, true);
  assert.equal(parseClaim({ kind: "cash", message: "Snapped in half" }, photo, order, now).ok, false);
  assert.equal(parseClaim({ kind: "refund", message: "bad" }, photo, order, now).ok, false);
  assert.equal(parseClaim({ kind: "refund", message: "Snapped in half" }, [{ type: "image/gif", size: 10 }], order, now).ok, false);
  assert.equal(parseClaim({ kind: "refund", message: "Snapped in half" }, Array(5).fill(photo[0]), order, now).ok, false);
  assert.equal(parseClaim({ kind: "refund", message: "Snapped in half" }, photo, { ...order, status: "shipped" }, now).ok, false);

  assert.equal(keepDetailsDays({}), 90);
  assert.equal(keepDetailsDays({ keepDetailsDays: 0 }), 0);
  assert.equal(dueAction({ status: "retired", retiredAt: "2026-01-01T00:00:00Z" }, { keepDetailsDays: 0 }, now), null);

  const { order: wiped, photos } = scrubOrder({
    name: "Kat",
    email: "k@example.com",
    contact: "k@example.com",
    number: "AP-ABCDEF",
    paid: { via: "kofi", transactionId: "t1", amount: "10.00", payerEmail: "k@example.com", payerName: "Kat", shipTo: "1 Road" },
    claims: [{ kind: "refund", state: "declined", message: "x", photos: ["claims/a/1.jpg"] }],
  });
  assert.deepEqual(photos, ["claims/a/1.jpg"]);
  assert.equal(wiped.paid.transactionId, "t1");
  assert.equal(wiped.paid.payerEmail, undefined);
  assert.equal(wiped.paid.shipTo, undefined);
  assert.equal(wiped.claims[0].message, undefined);
});

test("Done and Declined orders also lose the buyer's details after the keep time", async () => {
  const e = env();
  const start = new Date("2026-12-01T12:00:00Z");
  const { id } = await (await at(e, "/api/order", start, { method: "POST", body: { name: "Kat", email: "kat@example.com", message: "a dragon please" } })).json();
  const declined = await (await at(e, `/api/admin/orders/${id}`, start, { method: "PATCH", headers: auth, body: { status: "declined" } })).json();
  assert.equal(declined.retiredAt, start.toISOString());
  assert.deepEqual(await runLifecycle(e, new Date(start.getTime() + 89 * DAY_MS)), { retired: 0, scrubbed: 0 });
  assert.deepEqual(await runLifecycle(e, new Date(start.getTime() + 90 * DAY_MS)), { retired: 0, scrubbed: 1 });
  // An open request is never wiped by the clock.
  await at(e, "/api/order", start, { method: "POST", body: { name: "Sam", email: "sam@example.com", message: "a frog please" } });
  assert.deepEqual(await runLifecycle(e, new Date(start.getTime() + 900 * DAY_MS)), { retired: 0, scrubbed: 0 });
});
