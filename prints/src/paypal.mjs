// PayPal Checkout (Orders v2). The amount always comes from the stored order, never from the
// browser, and the shop's order number goes to PayPal as the Invoice ID, so it shows on the
// transaction in PayPal and on the buyer's receipt.
// Docs: https://developer.paypal.com/docs/api/orders/v2/

const BASES = { live: "https://api-m.paypal.com", sandbox: "https://api-m.sandbox.paypal.com" };

export function paypalConfigured(env) {
  return Boolean(env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET);
}

export function paypalBase(env) {
  // PAYPAL_API_BASE is only for local tests against a fake PayPal.
  if (env.PAYPAL_API_BASE) return env.PAYPAL_API_BASE.replace(/\/$/, "");
  return env.PAYPAL_ENV === "sandbox" ? BASES.sandbox : BASES.live;
}

// Tokens last about nine hours; keep one per isolate and refresh a little early.
let cached = { key: "", token: "", expires: 0 };

export async function accessToken(env, fetchImpl = fetch, now = Date.now()) {
  const key = `${paypalBase(env)}|${env.PAYPAL_CLIENT_ID}`;
  if (cached.key === key && cached.expires > now) return cached.token;
  const response = await fetchImpl(`${paypalBase(env)}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${btoa(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`)}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (!response.ok) throw new Error(`PayPal sign-in failed (${response.status}). Check PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET.`);
  const body = await response.json();
  cached = { key, token: body.access_token, expires: now + Math.max(60, Number(body.expires_in) - 300) * 1000 };
  return cached.token;
}

const money = (value) => Number(value).toFixed(2);

export function paypalOrderBody(order, settings) {
  const currency = order.currency || "USD";
  const shipping = order.itemId ? Number(settings?.shippingFee ?? 0) : 0;
  const itemTotal = Math.round((order.amount - shipping) * 100) / 100;
  const name = (order.itemTitle || "Custom 3D print").slice(0, 127);
  const unit = order.itemId ? Math.round((itemTotal / order.quantity) * 100) / 100 : itemTotal;
  const quantity = order.itemId ? order.quantity : 1;
  // PayPal checks item_total = unit x quantity exactly; when rounding breaks that, send one line.
  const exact = Math.round(unit * quantity * 100) === Math.round(itemTotal * 100);
  return {
    intent: "CAPTURE",
    purchase_units: [
      {
        reference_id: order.id,
        invoice_id: order.number,
        custom_id: order.id,
        description: `${order.number} · ${name}${order.color ? ` (${order.color})` : ""}`.slice(0, 127),
        amount: {
          currency_code: currency,
          value: money(order.amount),
          breakdown: {
            item_total: { currency_code: currency, value: money(itemTotal) },
            shipping: { currency_code: currency, value: money(shipping) },
          },
        },
        items: [
          {
            name: exact ? name : `${name} x${quantity}`.slice(0, 127),
            quantity: String(exact ? quantity : 1),
            unit_amount: { currency_code: currency, value: money(exact ? unit : itemTotal) },
            category: "PHYSICAL_GOODS",
            sku: order.number,
          },
        ],
      },
    ],
    payment_source: {
      paypal: {
        experience_context: {
          brand_name: (settings?.name || "Print shop").slice(0, 127),
          shipping_preference: "GET_FROM_FILE",
          user_action: "PAY_NOW",
        },
      },
    },
  };
}

async function call(env, path, body, fetchImpl, requestId) {
  const token = await accessToken(env, fetchImpl);
  const response = await fetchImpl(`${paypalBase(env)}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      // Lets PayPal treat a retried call as the same one.
      ...(requestId ? { "paypal-request-id": requestId } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const issue = result.details?.[0]?.issue || result.name || response.status;
    throw Object.assign(new Error(`PayPal said ${issue}`), { issue, status: response.status });
  }
  return result;
}

export function createPaypalOrder(env, order, settings, fetchImpl = fetch) {
  return call(env, "/v2/checkout/orders", paypalOrderBody(order, settings), fetchImpl);
}

export function capturePaypalOrder(env, paypalOrderId, fetchImpl = fetch) {
  return call(env, `/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, null, fetchImpl, `capture-${paypalOrderId}`);
}

// The parts of a capture worth keeping on the order, after checking it paid what was asked.
export function readCapture(result, order) {
  const unit = result.purchase_units?.[0] ?? {};
  const capture = unit.payments?.captures?.[0];
  if (result.status !== "COMPLETED" || !capture || !["COMPLETED", "PENDING"].includes(capture.status)) {
    return { ok: false, error: "The payment didn't go through." };
  }
  if (capture.amount?.currency_code !== (order.currency || "USD") || Number(capture.amount?.value) !== Number(order.amount)) {
    return { ok: false, error: "The paid amount doesn't match the order.", mismatch: true };
  }
  const address = unit.shipping?.address ?? {};
  const shipTo = [
    unit.shipping?.name?.full_name,
    address.address_line_1,
    address.address_line_2,
    [address.admin_area_2, address.admin_area_1, address.postal_code].filter(Boolean).join(" "),
    address.country_code,
  ]
    .filter(Boolean)
    .join(", ");
  return {
    ok: true,
    paid: {
      via: "paypal",
      at: capture.create_time || new Date().toISOString(),
      paypalOrderId: result.id,
      captureId: capture.id,
      captureStatus: capture.status,
      amount: capture.amount.value,
      currency: capture.amount.currency_code,
      payerEmail: result.payer?.email_address || "",
      payerName: [result.payer?.name?.given_name, result.payer?.name?.surname].filter(Boolean).join(" "),
      shipTo,
    },
  };
}
