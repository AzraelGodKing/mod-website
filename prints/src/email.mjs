// Emails to buyers when their order moves to Printing or Shipped. Sent through Resend
// (RESEND_API_KEY) or, if the Worker has one, a Cloudflare Email Service binding (EMAIL),
// from PRINTS_EMAIL_FROM, e.g. "Azrael's Prints <orders@azraelsmods.com>".
// Each kind goes out once per order; order.emails remembers when.

export const EMAIL_KINDS = ["printing", "shipped"];

export function emailConfigured(env) {
  return Boolean(env.PRINTS_EMAIL_FROM && (env.EMAIL || env.RESEND_API_KEY));
}

const escape = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function statusEmail(kind, order, settings, origin) {
  const shop = settings?.name || "Print shop";
  const what = order.itemTitle ? `${order.itemTitle}${order.quantity > 1 ? ` × ${order.quantity}` : ""}${order.color ? ` (${order.color})` : ""}` : "your custom print";
  const first = String(order.name || "").split(/\s+/)[0] || "there";
  const lines =
    kind === "printing"
      ? [
          `Hi ${first},`,
          `Good news: ${what} is on the printer now.`,
          "I'll email you again when it ships.",
        ]
      : [
          `Hi ${first},`,
          `${what[0].toUpperCase()}${what.slice(1)} is finished and on its way to you.`,
          order.trackingNote ? `Tracking: ${order.trackingNote}` : "",
          "Thanks for ordering. I hope you love it!",
        ];
  const body = lines.filter(Boolean);
  const subject = kind === "printing" ? `Your order ${order.number} is printing` : `Your order ${order.number} has shipped`;
  const footer = `Order ${order.number} · ${shop}${settings?.contactEmail ? ` · Questions? Just reply to this email.` : ""}`;
  const text = [...body, "", `— ${shop}`, origin, "", footer].join("\n");
  const html = `<!doctype html><html><body style="margin:0;background:#f6f1ea;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1f1b16">
<div style="max-width:520px;margin:0 auto;padding:28px 20px">
<p style="font-size:13px;letter-spacing:.12em;text-transform:uppercase;font-weight:700;color:#c24f14;margin:0 0 12px">${escape(shop)}</p>
<div style="background:#fffdf9;border:1px solid #e2d8cb;border-radius:14px;padding:22px">
<p style="margin:0 0 6px;font-size:13px;color:#6a6157">Order <b style="font-family:ui-monospace,Menlo,Consolas,monospace;color:#1f1b16">${escape(order.number)}</b></p>
${body.map((line) => `<p style="font-size:16px;line-height:1.55;margin:12px 0">${escape(line)}</p>`).join("\n")}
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
  if (!response.ok) throw new Error(body.message || `Resend said ${response.status}`);
  return { id: body.id ?? "" };
}
