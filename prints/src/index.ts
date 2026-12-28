// prints.azraelsmods.com: Azrael's 3D print shop. The shop page (public/index.html) reads
// /api/shop; /admin (public/admin.html) adds items, photos and time-lapse videos. All data
// lives in the PRINTS R2 bucket:
//   catalog.json          settings + every item (published or not)
//   media/<month>/<file>  photos, thumbnails, videos and video posters
//   orders/<id>.json      order requests from the shop page
//   claims/<id>/<n>.jpg   photos a buyer sent with a reprint/refund claim (admin only)
// Setup: prints/README.md.
import { tokenMatches } from "../../src/donors/donors.mjs";
import {
  IMAGE_TYPES,
  MAX_ORDER_BYTES,
  MAX_UPLOAD_BYTES,
  ORDER_STATUSES,
  PART_BYTES,
  VIDEO_TYPES,
  cleanCatalog,
  contentTypeFor,
  defaultSettings,
  emptyCatalog,
  isMediaKey,
  mediaKey,
  orderKey,
  cleanMoney,
  orderWebhookBody,
  paidWebhookBody,
  parseOrder,
  payPath,
  publicOrder,
  parseRange,
  publicCatalog,
  usedMediaKeys,
} from "./catalog.mjs";
import {
  EMAIL_KINDS,
  NOTICE_SHARE,
  deliver,
  drainQueue,
  emailConfigured,
  emailLimits,
  queuedEmails,
  readUsage,
  resumesAt,
  statusEmail,
  upgradeNotice,
  writeUsage,
} from "./email.mjs";
import { numberKey } from "./kofi.mjs";
import {
  CLAIM_DECISIONS,
  CLOSED_STATUSES,
  addClaim,
  claimPhotoKey,
  claimWebhookBody,
  decideClaim,
  dueAction,
  isClaimPhotoKey,
  markReceived,
  orderMetadata,
  parseClaim,
  publicClaim,
  retire,
  scrubOrder,
} from "./claims.mjs";
import { capturePaypalOrder, createPaypalOrder, paypalConfigured, readCapture } from "./paypal.mjs";

export interface Env {
  ASSETS: Fetcher;
  PRINTS: R2Bucket;
  // The admin password, shared with azraelsmods.com/admin. Without it /admin can't sign in.
  ADMIN_TOKEN?: string;
  // Optional Discord webhook, pinged for each new order request.
  PRINTS_ORDER_WEBHOOK?: string;
  // PayPal Checkout. Without both, the shop takes requests only.
  PAYPAL_CLIENT_ID?: string;
  PAYPAL_CLIENT_SECRET?: string;
  // "sandbox" to test with PayPal's sandbox accounts; anything else is live.
  PAYPAL_ENV?: string;
  // Emails to buyers (Printing / Shipped). PRINTS_EMAIL_FROM plus either RESEND_API_KEY or an
  // EMAIL send_email binding (Cloudflare Email Service; needs Workers Paid for any recipient).
  PRINTS_EMAIL_FROM?: string;
  RESEND_API_KEY?: string;
  EMAIL?: { send(message: Record<string, unknown>): Promise<{ messageId?: string }> };
  // Local tests only: a fake PayPal API.
  PAYPAL_API_BASE?: string;
  ORDER_LIMIT?: { limit(options: { key: string }): Promise<{ success: boolean }> };
}

type Catalog = ReturnType<typeof emptyCatalog>;

const CATALOG_KEY = "catalog.json";
const COOKIE = "prints_admin";
const COOKIE_DAYS = 30;
// One upload request carries at most a part plus a little slack.
const MAX_REQUEST_BYTES = PART_BYTES + 1024 * 1024;
// Four claim photos at most 8 MB each, plus the form.
const MAX_CLAIM_REQUEST_BYTES = 34 * 1024 * 1024;

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export async function readCatalog(env: Env): Promise<Catalog> {
  const object = await env.PRINTS.get(CATALOG_KEY);
  if (!object) return emptyCatalog();
  try {
    const stored = JSON.parse(await object.text()) as Catalog;
    // Settings added later (Ko-fi page, shipping…) get their defaults on older saves.
    return { ...emptyCatalog(), ...stored, settings: { ...defaultSettings(), ...(stored.settings ?? {}) } };
  } catch {
    return emptyCatalog();
  }
}

function bearer(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
}

function cookie(request: Request, name: string) {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return "";
}

// The cookie holds a hash of the password, not the password.
async function cookieValue(token: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`prints-admin:${token}`));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function isAdmin(request: Request, env: Env) {
  if (!env.ADMIN_TOKEN) return false;
  if (await tokenMatches(bearer(request), env.ADMIN_TOKEN)) return true;
  const fromCookie = cookie(request, COOKIE);
  return fromCookie ? tokenMatches(fromCookie, await cookieValue(env.ADMIN_TOKEN)) : false;
}

async function readJson(request: Request, max: number) {
  if (Number(request.headers.get("content-length") ?? 0) > max) return { error: "Too big" };
  const raw = await request.arrayBuffer();
  if (raw.byteLength > max) return { error: "Too big" };
  try {
    return { value: JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown> };
  } catch {
    return { error: "Not valid JSON" };
  }
}

// Photos and videos. Keys never change once written, so they can be cached for a year, and
// Range requests let a video start and seek without downloading the whole file.
export async function serveMedia(request: Request, env: Env, key: string): Promise<Response> {
  if (!isMediaKey(key)) return new Response("Not found", { status: 404 });
  const head = await env.PRINTS.head(key);
  if (!head) return new Response("Not found", { status: 404 });
  const headers = new Headers({
    "content-type": head.httpMetadata?.contentType || contentTypeFor(key),
    "cache-control": "public, max-age=31536000, immutable",
    "accept-ranges": "bytes",
    etag: head.httpEtag,
    "x-content-type-options": "nosniff",
  });
  if (request.headers.get("if-none-match") === head.httpEtag) return new Response(null, { status: 304, headers });
  const rangeHeader = request.headers.get("range");
  if (rangeHeader) {
    const range = parseRange(rangeHeader, head.size);
    if (!range) {
      headers.set("content-range", `bytes */${head.size}`);
      return new Response("Range not satisfiable", { status: 416, headers });
    }
    const object = await env.PRINTS.get(key, { range });
    if (!object) return new Response("Not found", { status: 404 });
    headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`);
    headers.set("content-length", String(range.length));
    return new Response(request.method === "HEAD" ? null : object.body, { status: 206, headers });
  }
  headers.set("content-length", String(head.size));
  if (request.method === "HEAD") return new Response(null, { headers });
  const object = await env.PRINTS.get(key);
  if (!object) return new Response("Not found", { status: 404 });
  return new Response(object.body, { headers });
}

function uploadType(name: string, declared: string) {
  const type = (declared || contentTypeFor(name)).toLowerCase();
  return IMAGE_TYPES.includes(type) || VIDEO_TYPES.includes(type) ? type : null;
}

async function handleOrder(request: Request, env: Env, now: Date) {
  if (request.method !== "POST") return json({ error: "Use POST" }, 405, { allow: "POST" });
  if (env.ORDER_LIMIT) {
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    const { success } = await env.ORDER_LIMIT.limit({ key: ip });
    if (!success) return json({ error: "Too many requests. Please wait a minute and try again." }, 429);
  }
  const body = await readJson(request, MAX_ORDER_BYTES);
  if (body.error) return json({ error: body.error === "Too big" ? "That message is too long." : body.error }, 400);
  const catalog = await readCatalog(env);
  if (catalog.settings?.acceptingOrders === false) return json({ error: "The shop isn't taking requests right now." }, 403);
  const parsed = parseOrder(body.value, catalog, now);
  if (!parsed.ok) {
    // A bot that filled the hidden field gets the same answer as a real request.
    if (parsed.spam) return json({ ok: true });
    return json({ error: parsed.error }, 400);
  }
  const order = parsed.order;
  if (!canPay(env, catalog)) order.amount = null;
  await saveOrder(env, order);
  // So a Ko-fi payment that names the order number can find it.
  await env.PRINTS.put(numberKey(order.number), JSON.stringify({ id: order.id }), { httpMetadata: { contentType: "application/json" } });
  await notify(env, orderWebhookBody(order, catalog.settings, new URL(request.url).origin));
  return json({ ok: true, id: order.id, number: order.number, payUrl: order.amount !== null ? payPath(order) : null });
}

function paypalOn(env: Env, catalog: Catalog) {
  return paypalConfigured(env) && catalog.settings?.paypalCheckout !== false;
}

function kofiOn(catalog: Catalog) {
  return catalog.settings?.kofiCheckout !== false && Boolean(catalog.settings?.kofiUrl);
}

// Some way to pay online: Ko-fi (default) or PayPal once its keys are added.
function canPay(env: Env, catalog: Catalog) {
  return paypalOn(env, catalog) || kofiOn(catalog);
}

async function saveOrder(env: Env, order: Record<string, unknown>) {
  await env.PRINTS.put(orderKey(order), JSON.stringify(order), {
    httpMetadata: { contentType: "application/json" },
    customMetadata: orderMetadata(order),
  });
}

async function readOrder(env: Env, id: string) {
  if (!/^[0-9]{14}-[a-f0-9]{6}$/.test(id)) return null;
  const object = await env.PRINTS.get(`orders/${id}.json`);
  return object ? JSON.parse(await object.text()) : null;
}

async function notify(env: Env, body: unknown) {
  if (!env.PRINTS_ORDER_WEBHOOK) return;
  try {
    await fetch(env.PRINTS_ORDER_WEBHOOK, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    console.log(JSON.stringify({ event: "prints-order-webhook", error: String(error) }));
  }
}

// /api/pay/<order id>: GET shows the order, POST .../create starts a PayPal order and
// POST .../capture finishes it. All need the order's own token (?t= or "t" in the body),
// which only the buyer's link and the admin page have.
async function handlePay(request: Request, env: Env, url: URL, now: Date): Promise<Response> {
  const match = /^\/api\/pay\/([0-9]{14}-[a-f0-9]{6})(?:\/(create|capture))?$/.exec(url.pathname);
  if (!match) return json({ error: "Not found" }, 404);
  const [, id, action] = match;
  const order = await readOrder(env, id);
  let body: Record<string, unknown> = {};
  if (request.method === "POST") body = (await readJson(request, 4096)).value ?? {};
  const token = String(body.t ?? url.searchParams.get("t") ?? "");
  if (!order || !order.payToken || !(await tokenMatches(token, order.payToken))) return json({ error: "That payment link isn't valid." }, 404);
  const catalog = await readCatalog(env);
  const payable = paypalOn(env, catalog);

  if (!action && request.method === "GET") {
    return json({
      order: { ...publicOrder(order), ...publicClaim(order, now) },
      paypal: payable ? { clientId: env.PAYPAL_CLIENT_ID } : null,
      kofi: kofiOn(catalog) ? { url: catalog.settings.kofiUrl } : null,
      shop: catalog.settings.name,
    });
  }
  if (request.method !== "POST") return json({ error: "Use POST" }, 405);
  if (order.paid) return json({ error: "This order is already paid.", order: publicOrder(order) }, 409);
  if (!payable) return json({ error: "PayPal isn't set up on this shop yet." }, 503);
  if (order.amount === null || order.amount === undefined || !(order.amount > 0)) {
    return json({ error: "This order doesn't have a price yet. I'll send you a link once it does." }, 409);
  }

  if (action === "create") {
    try {
      const created = await createPaypalOrder(env, order, catalog.settings);
      order.paypalOrderId = created.id;
      await saveOrder(env, order);
      return json({ id: created.id });
    } catch (error) {
      console.log(JSON.stringify({ event: "paypal-create", order: order.number, error: String(error) }));
      return json({ error: "PayPal couldn't start the payment. Please try again in a minute." }, 502);
    }
  }

  // capture
  const paypalOrderId = String(body.paypalOrderId ?? "");
  if (!paypalOrderId || paypalOrderId !== order.paypalOrderId) return json({ error: "That payment doesn't belong to this order." }, 400);
  let result;
  try {
    result = await capturePaypalOrder(env, paypalOrderId);
  } catch (error) {
    const issue = (error as { issue?: string }).issue;
    console.log(JSON.stringify({ event: "paypal-capture", order: order.number, error: String(error) }));
    // The buyer's card or balance was turned down: PayPal lets them pick another way to pay.
    if (issue === "INSTRUMENT_DECLINED") return json({ error: "PayPal declined that payment method.", retry: true }, 402);
    return json({ error: "PayPal couldn't finish the payment. You haven't been charged; please try again." }, 502);
  }
  const read = readCapture(result, order);
  if (!read.ok) {
    console.log(JSON.stringify({ event: "paypal-capture", order: order.number, error: read.error }));
    return json({ error: read.error }, 402);
  }
  // Status stays where it is: switching to Printing is what emails the buyer.
  order.paid = read.paid;
  order.updatedAt = now.toISOString();
  await saveOrder(env, order);
  await notify(env, paidWebhookBody(order, catalog.settings, url.origin));
  return json({ ok: true, order: publicOrder(order) });
}

// /api/claim/<order id>: the buyer reports a broken or wrong print, with photos, during the
// claim window after the order was marked Received. Multipart: t, kind, message, photo (1-4).
async function handleClaim(request: Request, env: Env, url: URL, now: Date): Promise<Response> {
  const match = /^\/api\/claim\/([0-9]{14}-[a-f0-9]{6})$/.exec(url.pathname);
  if (!match) return json({ error: "Not found" }, 404);
  if (request.method !== "POST") return json({ error: "Use POST" }, 405, { allow: "POST" });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_CLAIM_REQUEST_BYTES) return json({ error: "Those photos are too big." }, 413);
  if (env.ORDER_LIMIT) {
    const { success } = await env.ORDER_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "unknown" });
    if (!success) return json({ error: "Too many requests. Please wait a minute and try again." }, 429);
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Send the claim from your order page." }, 400);
  }
  const order = await readOrder(env, match[1]);
  const token = String(form.get("t") ?? "");
  if (!order || !order.payToken || !(await tokenMatches(token, order.payToken))) return json({ error: "That order link isn't valid." }, 404);
  const files = form.getAll("photo").filter((entry): entry is File => typeof entry !== "string");
  const parsed = parseClaim(
    { kind: String(form.get("kind") ?? ""), message: String(form.get("message") ?? "") },
    files.map((file) => ({ type: file.type, size: file.size })),
    order,
    now,
  );
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const photos: string[] = [];
  for (const [index, file] of files.entries()) {
    const key = claimPhotoKey(order, index + (order.claims ?? []).reduce((n: number, c: { photos?: string[] }) => n + (c.photos?.length ?? 0), 0), file.type);
    await env.PRINTS.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });
    photos.push(key);
  }
  addClaim(order, { kind: parsed.kind, message: parsed.message, photos }, now);
  await saveOrder(env, order);
  const catalog = await readCatalog(env);
  await notify(env, claimWebhookBody(order, order.claims.at(-1), catalog.settings, url.origin));
  return json({ ok: true, order: { ...publicOrder(order), ...publicClaim(order, now) } });
}

// Hourly: retire orders whose claim window ended, and wipe buyer details from orders retired
// longer than settings.keepDetailsDays. Reads only the orders that need it (R2 metadata).
export async function runLifecycle(env: Env, now = new Date()) {
  const settings = (await readCatalog(env)).settings;
  let retired = 0;
  let scrubbed = 0;
  let cursor: string | undefined;
  do {
    const page = await env.PRINTS.list({ prefix: "orders/", cursor, limit: 1000, include: ["customMetadata"] });
    for (const object of page.objects) {
      const action = dueAction(object.customMetadata, settings, now);
      if (!action) continue;
      const stored = await env.PRINTS.get(object.key);
      if (!stored) continue;
      const order = JSON.parse(await stored.text());
      if (action === "retire" && order.status === "received") {
        retire(order, now);
        retired += 1;
      } else if (action === "scrub" && CLOSED_STATUSES.includes(order.status) && !order.scrubbedAt) {
        const { photos } = scrubOrder(order, now);
        if (photos.length) await env.PRINTS.delete(photos);
        scrubbed += 1;
      } else continue;
      await saveOrder(env, order);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { retired, scrubbed };
}

async function listOrders(env: Env) {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.PRINTS.list({ prefix: "orders/", cursor, limit: 1000 });
    keys.push(...page.objects.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor && keys.length < 5000);
  // Ids start with the time, so the newest sort last.
  const newest = keys.sort().reverse().slice(0, 200);
  const orders = await Promise.all(
    newest.map(async (key) => {
      const object = await env.PRINTS.get(key);
      return object ? JSON.parse(await object.text()) : null;
    }),
  );
  return { orders: orders.filter(Boolean), total: keys.length };
}

async function handleAdmin(request: Request, env: Env, url: URL, now: Date): Promise<Response> {
  const path = url.pathname.slice("/api/admin".length);

  if (path === "/login" && request.method === "POST") {
    if (!env.ADMIN_TOKEN) return json({ error: "ADMIN_TOKEN isn't set on this site yet." }, 503);
    const body = await readJson(request, 4096);
    const token = typeof body.value?.token === "string" ? body.value.token : "";
    if (!(await tokenMatches(token, env.ADMIN_TOKEN))) return json({ error: "That password didn't match." }, 401);
    const value = await cookieValue(env.ADMIN_TOKEN);
    return json({ ok: true }, 200, {
      "set-cookie": `${COOKIE}=${value}; Path=/; Max-Age=${COOKIE_DAYS * 86400}; HttpOnly; Secure; SameSite=Strict`,
    });
  }
  if (path === "/logout" && request.method === "POST") {
    return json({ ok: true }, 200, { "set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` });
  }
  if (!(await isAdmin(request, env))) return json({ error: "Sign in first." }, 401);

  if (path === "/catalog") {
    if (request.method === "GET") {
      return json({
        ...(await readCatalog(env)),
        paypal: { ready: paypalConfigured(env), sandbox: env.PAYPAL_ENV === "sandbox" },
        email: await emailStatus(env, now),
      });
    }
    if (request.method === "PUT") {
      const body = await readJson(request, 2 * 1024 * 1024);
      if (body.error) return json({ error: body.error }, 400);
      const current = await readCatalog(env);
      // Two tabs open at once: refuse the older one instead of losing the newer save.
      if (current.updatedAt && body.value?.baseUpdatedAt !== current.updatedAt) {
        return json({ error: "The shop was saved from somewhere else. Reload to get the latest copy.", conflict: true }, 409);
      }
      const cleaned = cleanCatalog(body.value, now);
      if (!cleaned.ok) return json({ error: cleaned.error }, 400);
      await env.PRINTS.put(CATALOG_KEY, JSON.stringify(cleaned.catalog), { httpMetadata: { contentType: "application/json" } });
      return json(cleaned.catalog);
    }
    return json({ error: "Use GET or PUT" }, 405);
  }

  // A file up to PART_BYTES in one request: PUT /api/admin/upload?name=<file name>
  if (path === "/upload" && request.method === "PUT") {
    const name = url.searchParams.get("name") ?? "";
    const type = uploadType(name, request.headers.get("content-type") ?? "");
    if (!type) return json({ error: "Only photos (JPG, PNG, WebP, AVIF, GIF) and videos (MP4, WebM, MOV)." }, 415);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_REQUEST_BYTES) return json({ error: "Send it in parts." }, 413);
    const key = mediaKey(name, now);
    const object = await env.PRINTS.put(key, request.body, { httpMetadata: { contentType: type } });
    return json({ key, size: object?.size ?? 0, type });
  }

  // Bigger files (long time-lapses) go up in PART_BYTES pieces.
  if (path === "/upload/start" && request.method === "POST") {
    const body = await readJson(request, 4096);
    const name = String(body.value?.name ?? "");
    const type = uploadType(name, String(body.value?.type ?? ""));
    if (!type) return json({ error: "Only photos and videos (MP4, WebM, MOV)." }, 415);
    if (Number(body.value?.size ?? 0) > MAX_UPLOAD_BYTES) return json({ error: "That file is over 4 GB." }, 413);
    const key = mediaKey(name, now);
    const upload = await env.PRINTS.createMultipartUpload(key, { httpMetadata: { contentType: type } });
    return json({ key, uploadId: upload.uploadId, partBytes: PART_BYTES });
  }
  if (path === "/upload/part" && request.method === "PUT") {
    const key = url.searchParams.get("key") ?? "";
    const uploadId = url.searchParams.get("uploadId") ?? "";
    const part = Number(url.searchParams.get("part"));
    if (!isMediaKey(key) || !uploadId || !Number.isInteger(part) || part < 1 || part > 10000) return json({ error: "Bad part" }, 400);
    if (!request.body) return json({ error: "Empty part" }, 400);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_REQUEST_BYTES) return json({ error: "Part too big" }, 413);
    const uploaded = await env.PRINTS.resumeMultipartUpload(key, uploadId).uploadPart(part, request.body);
    return json({ partNumber: uploaded.partNumber, etag: uploaded.etag });
  }
  if ((path === "/upload/complete" || path === "/upload/abort") && request.method === "POST") {
    const body = await readJson(request, 1024 * 1024);
    const key = String(body.value?.key ?? "");
    const uploadId = String(body.value?.uploadId ?? "");
    if (!isMediaKey(key) || !uploadId) return json({ error: "Bad upload" }, 400);
    const upload = env.PRINTS.resumeMultipartUpload(key, uploadId);
    if (path === "/upload/abort") {
      await upload.abort();
      return json({ ok: true });
    }
    const parts = Array.isArray(body.value?.parts) ? (body.value.parts as R2UploadedPart[]) : [];
    const object = await upload.complete(parts.map((part) => ({ partNumber: Number(part.partNumber), etag: String(part.etag) })));
    return json({ key, size: object.size });
  }

  // Files no item uses any more (removed photos, abandoned uploads). Only ones older than a
  // day, so a file uploaded a minute ago and not saved yet is safe.
  if (path === "/media/cleanup" && request.method === "POST") {
    const used = usedMediaKeys(await readCatalog(env));
    const cutoff = now.getTime() - 86_400_000;
    const spare: string[] = [];
    let bytes = 0;
    let cursor: string | undefined;
    do {
      const page = await env.PRINTS.list({ prefix: "media/", cursor, limit: 1000 });
      for (const object of page.objects) {
        if (!used.has(object.key) && object.uploaded.getTime() < cutoff) {
          spare.push(object.key);
          bytes += object.size;
        }
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    for (let i = 0; i < spare.length; i += 1000) await env.PRINTS.delete(spare.slice(i, i + 1000));
    return json({ removed: spare.length, bytes });
  }

  if (path === "/orders" && request.method === "GET") return json(await listOrders(env));
  if (path.startsWith("/claims/") && request.method === "GET") {
    const key = decodeURIComponent(path.slice(1));
    if (!isClaimPhotoKey(key)) return json({ error: "Not found" }, 404);
    const object = await env.PRINTS.get(key);
    if (!object) return json({ error: "Not found" }, 404);
    return new Response(object.body, {
      headers: { "content-type": object.httpMetadata?.contentType || "image/jpeg", "cache-control": "private, max-age=3600" },
    });
  }
  const orderMatch = /^\/orders\/([0-9]{14}-[a-f0-9]{6})$/.exec(path);
  if (orderMatch && request.method === "PATCH") {
    const key = `orders/${orderMatch[1]}.json`;
    const object = await env.PRINTS.get(key);
    if (!object) return json({ error: "No such order" }, 404);
    const order = JSON.parse(await object.text());
    const body = await readJson(request, 8192);
    const status = String(body.value?.status ?? "");
    const before = order.status;
    if (ORDER_STATUSES.includes(status)) order.status = status;
    const settings = (await readCatalog(env)).settings;
    if (order.status !== before) {
      // Received starts the claim window; the hourly job retires the order when it ends.
      if (order.status === "received") markReceived(order, settings, now);
      else if (CLOSED_STATUSES.includes(order.status)) retire(order, now, order.status);
      else delete order.retireAt;
      if (!CLOSED_STATUSES.includes(order.status)) delete order.retiredAt;
    }
    // The answer to a buyer's claim: reprint, refund or decline. The buyer gets an email.
    const decision = String(body.value?.claimDecision ?? "");
    let claimDecided = false;
    if (CLAIM_DECISIONS.includes(decision)) {
      const decided = decideClaim(order, decision, String(body.value?.claimReply ?? ""), now);
      if (!decided.ok) return json({ error: decided.error }, 409);
      claimDecided = true;
    }
    if (typeof body.value?.trackingNote === "string") order.trackingNote = body.value.trackingNote.trim().slice(0, 300);
    // A quoted price for a custom request, so the buyer's pay link works.
    if ("amount" in (body.value ?? {}) && !order.paid) {
      order.amount = body.value?.amount === null || body.value?.amount === "" ? null : cleanMoney(body.value?.amount);
      order.currency = order.currency || (await readCatalog(env)).settings.currency;
    }
    if (!order.number) order.number = `AP-${order.id.slice(-6).toUpperCase()}`;
    if (!order.payToken) order.payToken = crypto.randomUUID().replace(/-/g, "");
    if (typeof body.value?.note === "string") order.note = body.value.note.slice(0, 2000);
    order.updatedAt = now.toISOString();
    // Moving to Printing or Shipped emails the buyer, once per kind; "resendEmail" sends again.
    const resend = String(body.value?.resendEmail ?? "");
    const kind = claimDecided
      ? "claim"
      : EMAIL_KINDS.includes(resend)
        ? resend
        : order.status !== before && EMAIL_KINDS.includes(order.status)
          ? order.status
          : "";
    let emailError = "";
    if (kind && order.email && (resend || kind === "claim" || !order.emails?.[kind])) {
      const catalog = await readCatalog(env);
      if (!emailConfigured(env)) emailError = "Email isn't set up on the site yet, so the buyer wasn't told.";
      else if (catalog.settings.emailUpdates === false && !resend && kind !== "claim") emailError = "";
      else {
        try {
          const message = statusEmail(kind, order, catalog.settings, url.origin);
          const result = await deliver(
            env,
            env.PRINTS,
            { to: order.email, replyTo: catalog.settings.contactEmail || undefined, ...message },
            { orderId: order.id, kind },
            now,
          );
          order.emails = {
            ...(order.emails ?? {}),
            [kind]: result.sent ? { at: now.toISOString(), id: result.sent.id } : { queuedAt: result.queued.at, resumesAt: result.queued.resumesAt },
          };
          await pingUsage(env, url.origin, now);
        } catch (error) {
          console.log(JSON.stringify({ event: "prints-email", order: order.number, kind, error: String(error) }));
          emailError = `The ${kind} email didn't send: ${(error as Error).message}`;
        }
      }
    }
    await env.PRINTS.put(key, JSON.stringify(order), {
      httpMetadata: { contentType: "application/json" },
      customMetadata: orderMetadata(order),
    });
    return json(emailError ? { ...order, emailError } : order);
  }
  if (orderMatch && request.method === "DELETE") {
    const photos = await env.PRINTS.list({ prefix: `claims/${orderMatch[1]}/` });
    if (photos.objects.length) await env.PRINTS.delete(photos.objects.map((object) => object.key));
    await env.PRINTS.delete(`orders/${orderMatch[1]}.json`);
    return json({ ok: true });
  }
  return json({ error: "Not found" }, 404);
}

const SITE_ORIGIN = "https://prints.azraelsmods.com";

// Email usage for /admin: counts, what's waiting, and the upgrade note.
async function emailStatus(env: Env, now = new Date()) {
  const limits = emailLimits(env);
  const usage = await readUsage(env.PRINTS, now);
  const queued = (await queuedEmails(env.PRINTS)).length;
  const lastKey = Object.keys(usage.months ?? {}).sort().pop();
  return {
    ready: emailConfigured(env),
    from: env.PRINTS_EMAIL_FROM ?? "",
    today: usage.dayCount,
    month: usage.monthCount,
    lastMonth: lastKey ? usage.months[lastKey] : null,
    daily: Number.isFinite(limits.daily) ? limits.daily : null,
    monthly: Number.isFinite(limits.monthly) ? limits.monthly : null,
    queued,
    resumesAt: queued ? resumesAt(usage, limits, now) : null,
    notice: upgradeNotice(usage, limits, queued),
  };
}

// Tells Discord, at most once a day while emails are waiting and once a month when 80% of the
// monthly allowance is used, that it's time to upgrade.
async function pingUsage(env: Env, origin: string, now = new Date()) {
  const limits = emailLimits(env);
  if (limits.provider !== "resend") return;
  const usage = await readUsage(env.PRINTS, now);
  const queued = (await queuedEmails(env.PRINTS)).length;
  const notices = { ...(usage.notices ?? {}) };
  let reason = "";
  if (queued && notices.queueDay !== usage.day) {
    notices.queueDay = usage.day;
    reason = "queue";
  } else if (usage.monthCount >= limits.monthly * NOTICE_SHARE && notices.nearMonth !== usage.month) {
    notices.nearMonth = usage.month;
    reason = "near";
  }
  if (!reason) return;
  await writeUsage(env.PRINTS, { ...usage, notices });
  const notice = upgradeNotice(usage, limits, queued);
  const catalog = await readCatalog(env);
  if (notice) {
    await notify(env, { username: catalog.settings.name, content: `**Email limit** ${notice.text}\n${origin}/admin#settings`, allowed_mentions: { parse: [] } });
  }
}

// Hourly: send queued emails once the daily (or monthly) allowance has reset.
export async function runQueue(env: Env, now = new Date()) {
  if (!emailConfigured(env)) return { sent: 0, left: 0 };
  const result = await drainQueue(
    env,
    env.PRINTS,
    async (entry: { orderId?: string; kind?: string }, sent: { id: string } | null, error?: string) => {
      if (!entry.orderId || !entry.kind) return;
      const order = await readOrder(env, entry.orderId);
      if (!order) return;
      order.emails = {
        ...(order.emails ?? {}),
        [entry.kind]: sent ? { at: now.toISOString(), id: sent.id } : { failedAt: now.toISOString(), error: String(error ?? "").slice(0, 200) },
      };
      await saveOrder(env, order);
    },
    now,
  );
  if (result.left) await pingUsage(env, SITE_ORIGIN, now);
  return { sent: result.sent, left: result.left };
}

// HTMLRewriter writes attribute values as given, so drop the characters that could end one.
const safeAttr = (value: string) => value.replace(/["<>]/g, "");

// /item/<slug> is the shop page; the page script shows the item. The title and link
// preview are filled in here so a shared link shows the print.
async function serveItemPage(request: Request, env: Env, url: URL) {
  const page = await env.ASSETS.fetch(new Request(new URL("/", url), request));
  const slug = decodeURIComponent(url.pathname.slice("/item/".length)).replace(/\/$/, "");
  const catalog = await readCatalog(env);
  const item = publicCatalog(catalog).items.find((entry) => entry.slug === slug);
  if (!item || typeof HTMLRewriter === "undefined") return page;
  const cover = item.media.find((media) => media.type === "image") ?? item.media[0];
  const image = cover ? `${url.origin}/${cover.type === "video" ? (cover.poster ?? cover.key) : cover.key}` : "";
  const title = `${item.title} · ${catalog.settings.name}`;
  const description = item.summary || item.description.slice(0, 180) || catalog.settings.tagline;
  return new HTMLRewriter()
    .on("title", { element: (el) => void el.setInnerContent(title) })
    .on('meta[property="og:title"]', { element: (el) => void el.setAttribute("content", safeAttr(title)) })
    .on('meta[name="description"], meta[property="og:description"]', {
      element: (el) => void el.setAttribute("content", safeAttr(description)),
    })
    .on('meta[property="og:image"]', { element: (el) => (image ? void el.setAttribute("content", image) : el.remove()) })
    .transform(page);
}

export async function handleRequest(request: Request, env: Env, now = new Date()): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  try {
    if (pathname === "/api/shop") {
      const catalog = await readCatalog(env);
      return json({ ...publicCatalog(catalog), checkout: canPay(env, catalog) }, 200, { "cache-control": "public, max-age=30" });
    }
    if (pathname.startsWith("/api/pay/")) return handlePay(request, env, url, now);
    if (pathname.startsWith("/api/claim/")) return handleClaim(request, env, url, now);
    if (pathname.startsWith("/pay/")) {
      const page = await env.ASSETS.fetch(new Request(new URL("/", url), request));
      const headers = new Headers(page.headers);
      headers.set("x-robots-tag", "noindex");
      headers.set("referrer-policy", "no-referrer");
      return new Response(page.body, { status: page.status, headers });
    }
    if (pathname === "/api/order") return handleOrder(request, env, now);
    if (pathname.startsWith("/api/admin/")) return handleAdmin(request, env, url, now);
    if (pathname.startsWith("/media/") && (request.method === "GET" || request.method === "HEAD")) {
      return serveMedia(request, env, decodeURIComponent(pathname.slice(1)));
    }
    if (pathname.startsWith("/item/")) return serveItemPage(request, env, url);
    if (pathname.startsWith("/api/")) return json({ error: "Not found" }, 404);
    return env.ASSETS.fetch(request);
  } catch (error) {
    console.log(JSON.stringify({ event: "prints-error", path: pathname, error: String(error) }));
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
}

export default {
  fetch(request: Request, env: Env) {
    return handleRequest(request, env);
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runQueue(env).then((result) => console.log(JSON.stringify({ event: "prints-email-queue-run", ...result }))));
    ctx.waitUntil(runLifecycle(env).then((result) => console.log(JSON.stringify({ event: "prints-order-lifecycle", ...result }))));
  },
} satisfies ExportedHandler<Env>;
