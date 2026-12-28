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
      store.set(key, { bytes, httpMetadata: options.httpMetadata, uploaded: new Date() });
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
        .map(([key, entry]) => ({ key, size: entry.bytes.byteLength, uploaded: entry.uploaded }));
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
    if (typeof body === "string" || body instanceof Uint8Array) init.body = body;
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
  assert.equal(parseOrder({ name: "Kat", contact: "kat@x.y" }, catalog).ok, false);
  assert.equal(parseOrder({ name: "Kat", contact: "kat@x.y", itemId: "gone" }, catalog).ok, false);
  assert.equal(parseOrder({ name: "Bot", contact: "b", message: "hi", website: "spam.example" }, catalog).spam, true);
  const ok = parseOrder({ name: "Kat", contact: "kat#1234", itemId: "item-0001", quantity: "500", color: "Gold" }, catalog);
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
  const order = await call(e, "/api/order", { method: "POST", body: { name: "Kat", contact: "kat@x.y", itemId: "vase-0001" } });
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
  const order = await call(e, "/api/order", { method: "POST", body: { name: "Kat", contact: "k", message: "a dragon" } });
  assert.equal(order.status, 403);
});
