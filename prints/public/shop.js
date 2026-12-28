// The shop page. Reads /api/shop once and shows either the shop (/) or one item
// (/item/<slug>). Everything from the catalog goes in with textContent, never as HTML.
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key in node && typeof value !== "string") node[key] = value;
      else node.setAttribute(key, value === true ? "" : value);
    }
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
    return node;
  };
  const mediaUrl = (key) => (key ? `/${key.split("/").map(encodeURIComponent).join("/")}` : "");
  const STATUS_LABEL = { available: "Ready to ship", "made-to-order": "Made to order", "sold-out": "Sold out" };

  let shop = { settings: {}, items: [] };
  let filter = { category: "", timelapseOnly: false };

  const money = (value) => {
    if (value === null || value === undefined) return "";
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency: shop.settings.currency || "USD" }).format(value);
    } catch {
      return `$${value.toFixed(2)}`;
    }
  };
  const priceText = (item) => {
    const price = money(item.price);
    if (price && item.priceNote) return `${price} ${item.priceNote}`;
    return price || item.priceNote || "Ask for a price";
  };
  const cover = (item) => item.media.find((media) => media.type === "image") ?? item.media[0];
  const coverSrc = (media, big = false) => {
    if (!media) return "";
    if (media.type === "video") return media.poster ? mediaUrl(media.poster) : "";
    return mediaUrl(big ? media.key : (media.thumb ?? media.key));
  };
  const timelapses = (item) => item.media.filter((media) => media.type === "video");

  // ---- Shop view ----------------------------------------------------------------------

  function applySettings() {
    const { settings } = shop;
    for (const node of $$("[data-shop-name]")) node.textContent = settings.name || "3D prints";
    $("[data-shop-tagline]").textContent = settings.tagline || "3D prints";
    $("[data-shop-about]").textContent = settings.about || "";
    $("#year").textContent = String(new Date().getFullYear());
    $("#foot-note").textContent = settings.contactEmail ? `Questions? ${settings.contactEmail}` : "";
  }

  function renderFilters() {
    const box = $("#filters");
    box.replaceChildren();
    const categories = [...new Set(shop.items.map((item) => item.category).filter(Boolean))].sort();
    const chip = (label, active, onClick, pressed = active) =>
      el("button", { type: "button", class: `chip${active ? " on" : ""}`, "aria-pressed": String(pressed), text: label, onclick: onClick });
    if (categories.length > 1) {
      box.append(chip("All", !filter.category, () => setFilter({ category: "" })));
      for (const category of categories) box.append(chip(category, filter.category === category, () => setFilter({ category })));
    }
    if (shop.items.some((item) => timelapses(item).length)) {
      box.append(
        chip("▶ Has time-lapse", filter.timelapseOnly, () => setFilter({ timelapseOnly: !filter.timelapseOnly })),
      );
    }
  }

  function setFilter(change) {
    filter = { ...filter, ...change };
    renderFilters();
    renderGrid();
  }

  function card(item) {
    const media = cover(item);
    const src = coverSrc(media);
    const hasVideo = timelapses(item).length > 0;
    const link = el("a", { href: `/item/${encodeURIComponent(item.slug)}`, class: "card-link", "data-nav": true });
    const pic = el("div", { class: "card-pic" });
    if (src) pic.append(el("img", { src, alt: media.alt || item.title, loading: "lazy", decoding: "async" }));
    else pic.append(el("div", { class: "card-blank", "aria-hidden": "true" }));
    if (hasVideo) pic.append(el("span", { class: "badge", text: "▶ Time-lapse" }));
    if (item.status === "sold-out") pic.append(el("span", { class: "badge sold", text: "Sold out" }));
    link.append(
      pic,
      el(
        "div",
        { class: "card-body" },
        el("h3", { text: item.title }),
        item.summary ? el("p", { class: "card-summary", text: item.summary }) : null,
        el("p", { class: "card-price", text: priceText(item) }),
      ),
    );
    return el("li", { class: `card${item.featured ? " featured" : ""}` }, link);
  }

  function renderGrid() {
    const grid = $("#grid");
    const status = $("#shop-status");
    const items = shop.items.filter(
      (item) => (!filter.category || item.category === filter.category) && (!filter.timelapseOnly || timelapses(item).length),
    );
    // Featured first, then newest.
    items.sort((a, b) => Number(b.featured) - Number(a.featured) || String(b.createdAt).localeCompare(String(a.createdAt)));
    grid.replaceChildren(...items.map(card));
    if (!shop.items.length) status.textContent = "The first prints are on the bed. Check back soon, or send a request below.";
    else if (!items.length) status.textContent = "Nothing matches those filters.";
    else status.textContent = "";
    status.hidden = !status.textContent;
  }

  function renderTimelapses() {
    const list = [];
    for (const item of shop.items) for (const video of timelapses(item)) if (video.timelapse !== false) list.push({ item, video });
    const section = $("#timelapses");
    section.hidden = !list.length;
    for (const link of $$("[data-timelapse-link]")) link.hidden = !list.length;
    $("#tl-grid").replaceChildren(
      ...list.slice(0, 12).map(({ item, video }) =>
        el(
          "li",
          { class: "tl-card" },
          el("video", {
            src: mediaUrl(video.key),
            poster: video.poster ? mediaUrl(video.poster) : undefined,
            controls: true,
            muted: true,
            playsInline: true,
            preload: "none",
            "aria-label": `Time-lapse: ${item.title}`,
          }),
          el(
            "div",
            { class: "tl-meta" },
            el("a", { href: `/item/${encodeURIComponent(item.slug)}`, "data-nav": true, text: item.title }),
            video.duration ? el("span", { class: "muted", text: duration(video.duration) }) : null,
          ),
        ),
      ),
    );

    // The hero plays the newest featured time-lapse (or the newest one), muted, on a loop.
    const pick = list.find(({ item }) => item.featured) ?? list[0];
    const hero = $("#hero-media");
    hero.hidden = !pick;
    if (pick) {
      const video = $("#hero-video");
      if (pick.video.poster) video.poster = mediaUrl(pick.video.poster);
      video.src = mediaUrl(pick.video.key);
      $("#hero-caption").textContent = `Time-lapse · ${pick.item.title}`;
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (calm) video.controls = true;
      else {
        video.preload = "auto";
        video.play().catch(() => (video.controls = true));
      }
    }
  }

  const duration = (seconds) => {
    const s = Math.round(seconds);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };

  // ---- Item view ----------------------------------------------------------------------

  function showStage(media, item) {
    const stage = $("#stage");
    stage.replaceChildren();
    if (!media) {
      stage.append(el("div", { class: "card-blank big", "aria-hidden": "true" }));
      return;
    }
    if (media.type === "video") {
      stage.append(
        el("video", {
          src: mediaUrl(media.key),
          poster: media.poster ? mediaUrl(media.poster) : undefined,
          controls: true,
          playsInline: true,
          preload: "metadata",
          "aria-label": media.alt || `Time-lapse: ${item.title}`,
        }),
      );
    } else {
      const img = el("img", { src: mediaUrl(media.key), alt: media.alt || item.title, decoding: "async" });
      const zoom = el("button", { type: "button", class: "zoom", "aria-label": "Open photo full size" }, img);
      zoom.addEventListener("click", () => openLightbox(mediaUrl(media.key), media.alt || item.title));
      stage.append(zoom);
    }
    for (const thumb of $$("#thumbs button")) thumb.setAttribute("aria-current", String(thumb.dataset.key === media.key));
  }

  function renderItem(item) {
    document.title = `${item.title} · ${shop.settings.name || "3D prints"}`;
    $("#item-category").textContent = item.category || "";
    $("#item-title").textContent = item.title;
    $("#item-price").textContent = priceText(item);
    const status = $("#item-status");
    status.textContent = STATUS_LABEL[item.status] ?? "";
    status.dataset.status = item.status;
    $("#item-summary").textContent = item.summary || "";
    const specs = $("#item-specs");
    specs.replaceChildren();
    for (const [label, value] of [
      ["Material", item.material],
      ["Colours", item.colors?.join(", ")],
      ["Size", item.size],
      ["Print time", item.printTime],
    ]) {
      if (value) specs.append(el("div", {}, el("dt", { text: label }), el("dd", { text: value })));
    }
    const description = $("#item-description");
    description.replaceChildren(...String(item.description || "").split(/\n{2,}/).filter(Boolean).map((para) => el("p", { text: para })));

    // Videos go first in the strip so the time-lapse is easy to find, but a photo opens first.
    const ordered = [...item.media];
    const thumbs = $("#thumbs");
    thumbs.replaceChildren(
      ...ordered.map((media, index) => {
        const src = coverSrc(media);
        const button = el(
          "button",
          {
            type: "button",
            "data-key": media.key,
            "aria-label": media.type === "video" ? `Play time-lapse ${index + 1}` : `Show photo ${index + 1}`,
          },
          src ? el("img", { src, alt: "", loading: "lazy" }) : el("span", { class: "thumb-blank" }),
          media.type === "video" ? el("span", { class: "thumb-play", "aria-hidden": "true", text: "▶" }) : null,
        );
        button.addEventListener("click", () => showStage(media, item));
        return el("li", {}, button);
      }),
    );
    thumbs.hidden = ordered.length < 2;
    showStage(cover(item), item);
    mountForms(item);
  }

  // ---- Order form ---------------------------------------------------------------------

  function mountForms(item) {
    for (const slot of $$("[data-order-form]")) {
      const forItem = slot.dataset.orderForm === "item";
      if (forItem && !item) continue;
      if (!forItem && slot.childElementCount) continue;
      slot.replaceChildren(buildForm(forItem ? item : null));
    }
  }

  function buildForm(item) {
    const form = $("#order-template").content.firstElementChild.cloneNode(true);
    const accepting = shop.settings.acceptingOrders !== false;
    $("[data-order-note]", form).textContent = shop.settings.orderNote || "";
    if (!item) {
      for (const node of $$(".item-only", form)) node.remove();
      $("textarea", form).required = true;
      $("textarea", form).previousSibling.textContent = "What would you like printed? ";
    } else {
      const select = $("select", form);
      const colors = item.colors?.length ? item.colors : [];
      if (colors.length) select.append(el("option", { value: "", text: "No preference" }), ...colors.map((c) => el("option", { value: c, text: c })));
      else $(".color-field", form).remove();
      if (item.status === "sold-out") $("textarea", form).placeholder = "This one is sold out, but I can print another. Let me know!";
      if (shop.checkout && item.price !== null && item.status !== "sold-out") {
        $("button[type=submit]", form).textContent = "Continue to payment";
      }
    }
    const status = $(".form-status", form);
    const submit = $("button[type=submit]", form);
    if (!accepting) {
      submit.disabled = true;
      status.textContent = "Requests are paused for now. Please check back soon.";
    }
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      if (!String(data.name || "").trim()) {
        status.textContent = "Please add your name.";
        status.dataset.kind = "error";
        form.name.focus();
        return;
      }
      if (!form.email.checkValidity() || !String(data.email || "").trim()) {
        status.textContent = "Please add a working email so I can tell you when it's printing.";
        status.dataset.kind = "error";
        form.email.focus();
        return;
      }
      if (!item && !String(data.message || "").trim()) {
        status.textContent = "Tell me a little about what you'd like printed.";
        status.dataset.kind = "error";
        form.message.focus();
        return;
      }
      submit.disabled = true;
      status.dataset.kind = "";
      status.textContent = "Sending…";
      try {
        const response = await fetch("/api/order", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...data, itemId: item?.id ?? "" }),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || "That didn't go through. Please try again.");
        if (body.payUrl) {
          history.pushState(null, "", body.payUrl);
          route();
          return;
        }
        form.replaceChildren(
          el(
            "div",
            { class: "sent" },
            el("p", { class: "sent-title", text: `Thanks! Your request is in${body.number ? ` as order ${body.number}` : ""}.` }),
            el("p", { class: "muted", text: "I'll reply soon with a price and when it can be printed." }),
          ),
        );
      } catch (error) {
        status.textContent = error.message;
        status.dataset.kind = "error";
        submit.disabled = false;
      }
    });
    return form;
  }

  // ---- Lightbox -----------------------------------------------------------------------

  function openLightbox(src, alt) {
    const box = $("#lightbox");
    $("#lightbox-img").src = src;
    $("#lightbox-img").alt = alt;
    box.showModal();
  }
  $("#lightbox").addEventListener("click", (event) => {
    if (event.target.id !== "lightbox-img") $("#lightbox").close();
  });

  // ---- Pay ----------------------------------------------------------------------------

  let paypalSdk = null;
  function loadPaypal(clientId, currency) {
    paypalSdk ??= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const params = new URLSearchParams({ "client-id": clientId, currency, intent: "capture", components: "buttons" });
      script.src = `https://www.paypal.com/sdk/js?${params}`;
      script.dataset.namespace = "paypal";
      script.onload = () => (window.paypal ? resolve(window.paypal) : reject(new Error("PayPal didn't load")));
      script.onerror = () => {
        paypalSdk = null;
        reject(new Error("PayPal didn't load. Check your connection or ad blocker, then refresh."));
      };
      document.head.append(script);
    });
    return paypalSdk;
  }

  async function renderPay(id) {
    const token = new URLSearchParams(location.search).get("t") || "";
    const status = $("#pay-status");
    const buttons = $("#paypal-buttons");
    buttons.replaceChildren();
    status.textContent = "Loading your order…";
    $("#pay-eyebrow").textContent = "Checkout";
    $("#claim-box").hidden = true;
    status.dataset.kind = "";
    let data;
    try {
      const response = await fetch(`/api/pay/${encodeURIComponent(id)}?t=${encodeURIComponent(token)}`);
      data = await response.json();
      if (!response.ok) throw new Error(data.error || "That payment link isn't valid.");
    } catch (error) {
      $("#pay-number").textContent = "";
      $("#pay-lines").replaceChildren();
      $("#pay-total").textContent = "";
      status.textContent = error.message;
      status.dataset.kind = "error";
      return;
    }
    const order = data.order;
    document.title = `Order ${order.number} · ${data.shop || shop.settings.name || "3D prints"}`;
    $("#pay-number").textContent = order.number;
    const currencyMoney = (value) => {
      try {
        return new Intl.NumberFormat(undefined, { style: "currency", currency: order.currency }).format(value);
      } catch {
        return `${value} ${order.currency}`;
      }
    };
    const lines = [
      ["Print", order.itemTitle ? `${order.itemTitle} × ${order.quantity}` : "Custom print"],
      ["Colour", order.color],
      ["Shipping", order.itemTitle && shop.settings.shippingFee ? currencyMoney(shop.settings.shippingFee) : ""],
    ];
    $("#pay-lines").replaceChildren(...lines.filter(([, v]) => v).map(([k, v]) => el("div", {}, el("dt", { text: k }), el("dd", { text: v }))));
    $("#pay-total").textContent = order.amount !== null ? currencyMoney(order.amount) : "To be confirmed";
    $("#pay-link-note").textContent = order.paid ? "" : "You can come back to this page later: bookmark it, or use the link I send you.";

    const showPaid = (paid) => {
      buttons.replaceChildren(
        el(
          "div",
          { class: "sent" },
          el("p", { class: "sent-title", text: `Paid. Thank you! Order ${paid.number} is in the queue.` }),
          el("p", { class: "muted", text: `${paid.paidVia === "kofi" ? "Ko-fi" : "PayPal"} has emailed you a receipt. I'll email you when it starts printing.` }),
        ),
      );
      status.textContent = "";
      $("#pay-link-note").textContent = "";
    };
    renderClaim(id, token, order);
    if (order.paid || ["received", "claim", "retired"].includes(order.status)) {
      $("#pay-eyebrow").textContent = "Your order";
      if (order.status !== "printing" && order.status !== "shipped" && order.status !== "open") {
        buttons.replaceChildren();
        status.textContent = "";
        $("#pay-link-note").textContent = "";
        return;
      }
    }
    if (order.paid) return showPaid(order);
    if (order.amount === null) {
      status.textContent = "I haven't priced this one yet. I'll send you this link with a total once I have.";
      return;
    }
    if (!data.paypal && !data.kofi) {
      status.textContent = "Online payment isn't switched on right now. I'll reply with how to pay.";
      return;
    }
    status.textContent = "";
    if (data.kofi) {
      buttons.append(kofiSteps(order, data.kofi.url, currencyMoney));
      watchForPayment(id, token, showPaid);
    }
    if (!data.paypal) return;
    status.textContent = "Loading PayPal…";
    let paypal;
    try {
      paypal = await loadPaypal(data.paypal.clientId, order.currency);
    } catch (error) {
      status.textContent = error.message;
      status.dataset.kind = "error";
      return;
    }
    status.textContent = "";
    const post = async (path, body) => {
      const response = await fetch(`/api/pay/${encodeURIComponent(id)}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ t: token, ...body }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(result.error || "Something went wrong."), result);
      return result;
    };
    paypal
      .Buttons({
        style: { layout: "vertical", shape: "pill", label: "pay" },
        createOrder: async () => (await post("create")).id,
        onApprove: async (approved, actions) => {
          status.textContent = "Finishing up…";
          status.dataset.kind = "";
          try {
            const result = await post("capture", { paypalOrderId: approved.orderID });
            showPaid(result.order);
          } catch (error) {
            if (error.retry && actions?.restart) return actions.restart();
            status.textContent = error.message;
            status.dataset.kind = "error";
          }
        },
        onCancel: () => {
          status.textContent = "Payment cancelled. Nothing was charged; you can try again whenever you're ready.";
          status.dataset.kind = "";
        },
        onError: (error) => {
          status.textContent = error?.message || "PayPal ran into a problem. Please try again.";
          status.dataset.kind = "error";
        },
      })
      .render(buttons);
  }

  // After delivery: a reprint/refund claim with photos, while the window is open.
  const longDate = (iso) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "long" });
  const CLAIM_RESULT = {
    open: (kind) => `Thanks, I've got your request for a ${kind}. I'll look at your photos and email you.`,
    "approved-reprint": () => "Your reprint was approved. I'll email you when it ships.",
    "approved-refund": () => "Your refund was approved. It goes back the way you paid and can take a few days to show.",
    declined: () => "I looked at your photos and wasn't able to offer a reprint or refund for this one. Check your email for details.",
  };

  function renderClaim(id, token, order) {
    const box = $("#claim-box");
    const parts = [];
    if (order.claim && (order.claim.state === "open" || !order.canClaim)) {
      parts.push(el("h2", { id: "claim-title", text: "Your claim" }), el("p", { text: CLAIM_RESULT[order.claim.state]?.(order.claim.kind) ?? "" }));
      if (order.claim.reply) parts.push(el("blockquote", { text: order.claim.reply }));
    }
    if (order.canClaim) {
      parts.push(
        el("h2", { id: "claim-title", text: "Something wrong with your print?" }),
        el("p", {
          text: `If it arrived broken or isn't what you ordered, you can ask for a reprint or a refund until ${longDate(order.claimUntil)}. Please include at least one photo that shows the problem.`,
        }),
        claimForm(id, token),
      );
    } else if (order.status === "retired" && !order.claim) {
      parts.push(el("h2", { id: "claim-title", text: "Order closed" }), el("p", { class: "muted", text: "This order is complete. Thanks for ordering!" }));
    } else if (order.status === "received" && !order.canClaim && !order.claim) {
      parts.push(el("h2", { id: "claim-title", text: "Delivered" }), el("p", { class: "muted", text: "The time to report a problem with this order has ended." }));
    }
    box.replaceChildren(...parts);
    box.hidden = parts.length === 0;
  }

  // Shrinks a photo to at most 2000px so it uploads quickly and stays under the 8 MB limit.
  async function shrinkPhoto(file) {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
      return blob ? new File([blob], "photo.jpg", { type: "image/jpeg" }) : file;
    } catch {
      return file;
    }
  }

  function claimForm(id, token) {
    const kinds = el(
      "fieldset",
      { class: "claim-kinds" },
      el("legend", { text: "What would you like?" }),
      el("label", {}, el("input", { type: "radio", name: "kind", value: "reprint", checked: true }), " A reprint"),
      el("label", {}, el("input", { type: "radio", name: "kind", value: "refund" }), " A refund"),
    );
    const message = el("textarea", { name: "message", rows: 4, maxlength: 2000, required: true, id: "claim-message" });
    const files = el("input", { type: "file", name: "photo", accept: "image/jpeg,image/png,image/webp,image/heic,image/*", multiple: true, required: true, id: "claim-photos" });
    const previews = el("div", { class: "claim-previews" });
    const status = el("p", { class: "form-status", role: "status", "aria-live": "polite" });
    const submit = el("button", { class: "button", type: "submit", text: "Send claim" });
    files.addEventListener("change", () => {
      previews.replaceChildren(
        ...[...files.files].slice(0, 4).map((file) => el("img", { src: URL.createObjectURL(file), alt: `Selected photo: ${file.name}` })),
      );
      if (files.files.length > 4) status.textContent = "Only the first 4 photos will be sent.";
    });
    const form = el(
      "form",
      { class: "claim-form", novalidate: true },
      kinds,
      el("label", { for: "claim-message" }, "What's wrong with it?"),
      message,
      el("label", { for: "claim-photos" }, "Photos of the problem ", el("span", { class: "muted", text: "(1 to 4)" })),
      files,
      previews,
      el("div", { class: "form-actions" }, submit),
      status,
    );
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      status.dataset.kind = "error";
      if (message.value.trim().length < 10) return void ((status.textContent = "Tell me what's wrong with the print."), message.focus());
      if (!files.files.length) return void ((status.textContent = "Add at least one photo that shows the problem."), files.focus());
      submit.disabled = true;
      status.dataset.kind = "";
      status.textContent = "Sending…";
      try {
        const body = new FormData();
        body.set("t", token);
        body.set("kind", form.elements.kind.value);
        body.set("message", message.value);
        for (const file of [...files.files].slice(0, 4)) body.append("photo", await shrinkPhoto(file));
        const response = await fetch(`/api/claim/${encodeURIComponent(id)}`, { method: "POST", body });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "That didn't send. Please try again.");
        renderClaim(id, token, result.order);
        $("#claim-box").focus?.();
      } catch (error) {
        status.textContent = error.message;
        status.dataset.kind = "error";
        submit.disabled = false;
      }
    });
    return form;
  }

  // Ko-fi can't be told the order number, so the buyer copies it into the Ko-fi message.
  function kofiSteps(order, kofiUrl, currencyMoney) {
    const copyButton = (value, label) => {
      const button = el("button", { type: "button", class: "copy", text: "Copy", "aria-label": `Copy ${label}` });
      button.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(value);
          button.textContent = "Copied";
        } catch {
          button.textContent = "Select and copy";
        }
        setTimeout(() => (button.textContent = "Copy"), 1800);
      });
      return button;
    };
    const total = order.paidSoFar ? Math.round((order.amount - order.paidSoFar) * 100) / 100 : order.amount;
    const amountText = Number(total).toFixed(2);
    return el(
      "div",
      { class: "kofi" },
      el("h2", { text: "Pay with Ko-fi" }),
      order.paidSoFar ? el("p", { class: "muted", text: `${currencyMoney(order.paidSoFar)} received so far. This is what's left.` }) : null,
      el(
        "ol",
        { class: "kofi-steps" },
        el("li", {}, el("span", { text: "Copy your order number " }), el("code", { text: order.number }), copyButton(order.number, "order number")),
        el(
          "li",
          {},
          el("span", { text: "On Ko-fi, pick a custom amount of " }),
          el("code", { text: currencyMoney(total) }),
          copyButton(amountText, "amount"),
        ),
        el("li", { text: "Paste the order number into the Ko-fi message box, then pay. You can tick “make private” if you'd rather it isn't shown on my page." }),
      ),
      el("a", { class: "button kofi-button", href: kofiUrl, target: "_blank", rel: "noopener", text: "Open Ko-fi ↗" }),
      el("p", { class: "muted small-print", text: "Keep this page open: it updates by itself when your payment arrives. If you forget the number, paying the exact total from the email on your order still works." }),
    );
  }

  // Checks the order every 8 seconds for 30 minutes (only while the tab is visible).
  let watching = null;
  function watchForPayment(id, token, showPaid) {
    clearInterval(watching);
    const started = Date.now();
    watching = setInterval(async () => {
      if (!location.pathname.startsWith("/pay/") || Date.now() - started > 30 * 60_000) return clearInterval(watching);
      if (document.hidden) return;
      try {
        const response = await fetch(`/api/pay/${encodeURIComponent(id)}?t=${encodeURIComponent(token)}`, { cache: "no-store" });
        const data = await response.json();
        if (data.order?.paid) {
          clearInterval(watching);
          showPaid(data.order);
        }
      } catch {}
    }, 8000);
  }

  // ---- Routing ------------------------------------------------------------------------

  function route() {
    const pay = /^\/pay\/([^/]+)\/?$/.exec(location.pathname);
    $("#pay-view").hidden = !pay;
    if (pay) {
      $("#home-view").hidden = true;
      $("#item-view").hidden = true;
      renderPay(decodeURIComponent(pay[1]));
      window.scrollTo(0, 0);
      return;
    }
    const match = /^\/item\/([^/]+)\/?$/.exec(location.pathname);
    const item = match ? shop.items.find((entry) => entry.slug === decodeURIComponent(match[1])) : null;
    $("#home-view").hidden = Boolean(item);
    $("#item-view").hidden = !item;
    if (item) {
      renderItem(item);
      window.scrollTo(0, 0);
      return;
    }
    document.title = shop.settings.name || "3D prints";
    if (match) {
      history.replaceState(null, "", "/");
      $("#shop-status").textContent = "That print isn't listed any more. Here's everything else.";
      $("#shop-status").hidden = false;
    }
    const target = location.hash && document.getElementById(location.hash.slice(1));
    if (target) target.scrollIntoView();
  }

  document.addEventListener("click", (event) => {
    const link = event.target.closest("a[data-nav]");
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    const url = new URL(link.href);
    if (url.origin !== location.origin) return;
    event.preventDefault();
    const sameView = url.pathname === location.pathname;
    history.pushState(null, "", url.pathname + url.hash);
    if (sameView && url.hash) document.getElementById(url.hash.slice(1))?.scrollIntoView({ behavior: "smooth" });
    else route();
  });
  window.addEventListener("popstate", route);

  async function start() {
    try {
      const response = await fetch("/api/shop");
      if (!response.ok) throw new Error();
      shop = await response.json();
    } catch {
      $("#shop-status").textContent = "The shop didn't load. Please refresh the page.";
      return;
    }
    applySettings();
    renderFilters();
    renderGrid();
    renderTimelapses();
    mountForms(null);
    route();
  }
  start();
})();
