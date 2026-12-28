// Ko-fi checkout for the print shop. Ko-fi links can't pre-fill a message, so the pay page asks
// the buyer to paste their order number (AP-XXXXXX) into the Ko-fi message. Ko-fi sends every
// payment to azraelsmods.com/api/kofi (one webhook per Ko-fi account); that route calls
// applyKofiPayment with the shop's R2 bucket. A payment that names an order, or that comes from
// the order's email for its exact total, pays that order and is not listed as a donation.
import { orderMetadata } from "./claims.mjs";

const NUMBER = /\bAP-?([2-9A-HJKMNP-Z]{6})\b/i;
const MATCH_DAYS = 30;

export const numberKey = (number) => `order-numbers/${number}.json`;

export function kofiPayload(rawBody) {
  const data = new URLSearchParams(rawBody).get("data");
  if (!data) return null;
  try {
    const payload = JSON.parse(data);
    return payload && typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
}

export function findOrderNumber(text) {
  const match = NUMBER.exec(String(text ?? ""));
  return match ? `AP-${match[1].toUpperCase()}` : null;
}

async function readJson(bucket, key) {
  const object = await bucket.get(key);
  if (!object) return null;
  try {
    return JSON.parse(await object.text());
  } catch {
    return null;
  }
}

async function orderByNumber(bucket, number) {
  const pointer = await readJson(bucket, numberKey(number));
  if (pointer?.id) return readJson(bucket, `orders/${pointer.id}.json`);
  // Orders from before the index: look through recent ones.
  for (const order of await recentOrders(bucket)) if (order.number === number) return order;
  return null;
}

async function recentOrders(bucket, now = new Date()) {
  const cutoff = new Date(now.getTime() - MATCH_DAYS * 86_400_000).toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const keys = [];
  let cursor;
  do {
    const page = await bucket.list({ prefix: "orders/", cursor, limit: 1000 });
    keys.push(...page.objects.map((object) => object.key).filter((key) => key.slice("orders/".length, "orders/".length + 14) >= cutoff));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const orders = await Promise.all(keys.sort().reverse().slice(0, 300).map((key) => readJson(bucket, key)));
  return orders.filter(Boolean);
}

const cents = (value) => Math.round(Number(value) * 100);

/**
 * Pays a shop order from a Ko-fi webhook payload, if it belongs to one.
 * @returns {Promise<{ matched: false } | { matched: true, order: object, paid: boolean, repeat: boolean, short: number }>}
 */
export async function applyKofiPayment(bucket, payload, now = new Date()) {
  if (!bucket || !payload) return { matched: false };
  const transactionId = String(payload.kofi_transaction_id || payload.message_id || "");
  const email = String(payload.email || "").trim().toLowerCase();
  const number = findOrderNumber(payload.message);
  let order = number ? await orderByNumber(bucket, number) : null;
  let matchedBy = order ? "number" : "";
  // Forgot the number: the order's own email paying its exact total still counts.
  if (!order && email && payload.amount) {
    const candidates = (await recentOrders(bucket, now)).filter(
      (entry) => !entry.paid && entry.email === email && entry.amount !== null && cents(entry.amount) === cents(payload.amount),
    );
    if (candidates.length === 1) {
      order = candidates[0];
      matchedBy = "email";
    }
  }
  if (!order) return { matched: false };

  const repeat = order.paid?.transactionId === transactionId || (order.payments ?? []).some((p) => p.transactionId === transactionId);
  if (repeat) return { matched: true, order, paid: Boolean(order.paid), repeat: true, short: 0 };

  const payment = {
    via: "kofi",
    at: Number.isNaN(Date.parse(payload.timestamp)) ? now.toISOString() : new Date(payload.timestamp).toISOString(),
    transactionId,
    amount: String(payload.amount ?? ""),
    currency: String(payload.currency || "").toUpperCase(),
    payerName: String(payload.from_name || "").slice(0, 80),
    payerEmail: email,
    matchedBy,
    shipTo: shipTo(payload.shipping),
  };
  const sameCurrency = !payment.currency || payment.currency === (order.currency || "USD");
  const owed = order.amount === null || order.amount === undefined ? null : cents(order.amount);
  const already = (order.payments ?? []).reduce((sum, p) => sum + cents(p.amount), 0);
  const total = already + cents(payment.amount);
  let short = 0;
  if (!order.paid && sameCurrency && owed !== null && total >= owed) {
    order.paid = { ...payment, amount: (total / 100).toFixed(2) };
  } else {
    order.payments = [...(order.payments ?? []), payment];
    short = owed === null ? 0 : Math.max(0, owed - total) / 100;
  }
  order.updatedAt = now.toISOString();
  await bucket.put(`orders/${order.id}.json`, JSON.stringify(order), {
    httpMetadata: { contentType: "application/json" },
    customMetadata: orderMetadata(order),
  });
  const shopName = (await readJson(bucket, "catalog.json"))?.settings?.name ?? null;
  return { matched: true, order, paid: Boolean(order.paid), repeat: false, short, sameCurrency, shopName };
}

function shipTo(shipping) {
  if (!shipping || typeof shipping !== "object") return "";
  return [shipping.full_name, shipping.street_address, [shipping.city, shipping.state_or_province, shipping.postal_code].filter(Boolean).join(" "), shipping.country]
    .filter(Boolean)
    .join(", ")
    .slice(0, 300);
}

export function kofiWebhookBody(result, shopName, origin = "https://prints.azraelsmods.com") {
  const order = result.order;
  const head = result.paid
    ? `**Paid: ${order.number}** ${order.paid.amount} ${order.paid.currency || order.currency} via Ko-fi`
    : `**Ko-fi payment for ${order.number} doesn't cover it**${result.short ? ` (${result.short.toFixed(2)} ${order.currency} short)` : ""}${result.sameCurrency === false ? " (different currency)" : ""}`;
  const lines = [
    head,
    order.itemTitle ? `${order.itemTitle} x${order.quantity}${order.color ? ` (${order.color})` : ""}` : "Custom request",
    `From ${order.name} (${order.contact})`,
    (order.paid ?? order.payments?.at(-1))?.matchedBy === "email" ? "Matched by email and amount (no order number in the Ko-fi message)." : "",
    `${origin}/admin#orders`,
  ].filter(Boolean);
  return { username: shopName || "Print shop", content: lines.join("\n").slice(0, 1900), allowed_mentions: { parse: [] } };
}
