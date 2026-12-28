// /admin for the print shop. Sign in with the site's ADMIN_TOKEN, then add items, drop in
// photos and time-lapse videos, and answer order requests. Every change saves by itself a
// moment later. Text from orders goes in with textContent, never as HTML.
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

  // One request can carry about 100 MB, so anything over a part goes up in pieces.
  const PART = 20 * 1024 * 1024;
  const PHOTO_EDGE = 2400;
  const THUMB_EDGE = 640;
  const POSTER_EDGE = 1280;

  let catalog = null;
  let selectedId = null;
  let saveTimer = null;
  let saving = false;
  let pendingSave = false;
  let activeUploads = 0;
  let orders = [];
  let orderFilter = "open";

  // ---- API ----------------------------------------------------------------------------

  async function api(path, options = {}) {
    const response = await fetch(`/api/admin${path}`, { credentials: "same-origin", ...options });
    const body = await response.json().catch(() => ({}));
    if (response.status === 401 && path !== "/login") {
      showLogin();
      throw new Error("Signed out. Sign in again.");
    }
    if (!response.ok) throw Object.assign(new Error(body.error || `Request failed (${response.status})`), { body, status: response.status });
    return body;
  }

  function setSaveState(text, kind = "") {
    const node = $("#save-state");
    node.textContent = text;
    node.dataset.kind = kind;
  }

  function queueSave() {
    setSaveState("Unsaved changes…", "pending");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 900);
  }

  async function save() {
    clearTimeout(saveTimer);
    if (saving) {
      pendingSave = true;
      return;
    }
    saving = true;
    setSaveState("Saving…", "pending");
    try {
      const saved = await api("/catalog", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...catalog, baseUpdatedAt: catalog.updatedAt }),
      });
      // Keep what's on screen (it may have changed while this save was out) and take only
      // the server's addresses and times.
      catalog.updatedAt = saved.updatedAt;
      for (const item of catalog.items) {
        const stored = saved.items.find((entry) => entry.id === item.id);
        if (stored) Object.assign(item, { slug: stored.slug, createdAt: stored.createdAt, updatedAt: stored.updatedAt });
      }
      setSaveState(`Saved ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`, "ok");
      renderList();
      updateViewLink();
    } catch (error) {
      setSaveState(error.body?.conflict ? "Saved elsewhere. Reload the page." : `Not saved: ${error.message}`, "error");
    } finally {
      saving = false;
      if (pendingSave) {
        pendingSave = false;
        save();
      }
    }
  }

  window.addEventListener("beforeunload", (event) => {
    if (activeUploads || saveTimer || saving) {
      event.preventDefault();
      event.returnValue = "";
    }
  });

  // ---- Sign in ------------------------------------------------------------------------

  function showLogin() {
    $("#login").hidden = false;
    $("#tabs").hidden = true;
    $("#sign-out").hidden = true;
    for (const tab of ["items", "orders", "settings"]) $(`#tab-${tab}`).hidden = true;
    $("#login input").focus();
  }

  $("#login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const status = $("#login-status");
    status.textContent = "Checking…";
    try {
      await api("/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: event.target.token.value }),
      });
      event.target.reset();
      status.textContent = "";
      await start();
    } catch (error) {
      status.textContent = error.message;
      status.dataset.kind = "error";
    }
  });

  $("#sign-out").addEventListener("click", async () => {
    await api("/logout", { method: "POST" }).catch(() => {});
    showLogin();
  });

  // ---- Tabs ---------------------------------------------------------------------------

  function showTab() {
    const tab = ["items", "orders", "settings"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "items";
    for (const name of ["items", "orders", "settings"]) $(`#tab-${name}`).hidden = name !== tab;
    for (const link of $$("#tabs a")) link.setAttribute("aria-current", String(link.dataset.tab === tab));
    if (tab === "orders") loadOrders();
  }
  window.addEventListener("hashchange", showTab);

  // ---- Items --------------------------------------------------------------------------

  const selected = () => catalog.items.find((item) => item.id === selectedId) ?? null;
  const coverOf = (item) => {
    const media = item.media.find((m) => m.type === "image") ?? item.media[0];
    if (!media) return "";
    return mediaUrl(media.type === "video" ? (media.poster ?? "") : (media.thumb ?? media.key));
  };

  function renderList() {
    const list = $("#item-list");
    list.replaceChildren(
      ...catalog.items.map((item) => {
        const src = coverOf(item);
        const button = el(
          "button",
          { type: "button", class: "item-row", "aria-current": String(item.id === selectedId) },
          src ? el("img", { src, alt: "", loading: "lazy" }) : el("span", { class: "row-blank" }),
          el(
            "span",
            { class: "row-text" },
            el("strong", { text: item.title || "Untitled" }),
            el("span", {
              class: "muted",
              text: [item.published ? "In the shop" : "Hidden", item.media.some((m) => m.type === "video") ? "▶ time-lapse" : ""]
                .filter(Boolean)
                .join(" · "),
            }),
          ),
        );
        button.addEventListener("click", () => select(item.id));
        return el("li", {}, button);
      }),
    );
    const categories = [...new Set(catalog.items.map((item) => item.category).filter(Boolean))];
    $("#category-list").replaceChildren(...categories.map((value) => el("option", { value })));
  }

  function select(id) {
    selectedId = id;
    renderList();
    renderEditor();
  }

  function renderEditor() {
    const item = selected();
    $("#empty-editor").hidden = Boolean(item);
    $("#item-form").hidden = !item;
    if (!item) return;
    const form = $("#item-form");
    $("#editor-title").textContent = item.title || "New item";
    for (const name of ["title", "category", "summary", "priceNote", "material", "size", "printTime", "description", "status"]) {
      form.elements[name].value = item[name] ?? "";
    }
    form.elements.price.value = item.price ?? "";
    form.elements.colors.value = (item.colors ?? []).join(", ");
    form.elements.published.checked = item.published;
    form.elements.featured.checked = item.featured;
    updateViewLink();
    renderMedia();
  }

  function updateViewLink() {
    const item = selected();
    const link = $("#view-item");
    if (!item) return;
    link.href = `/item/${encodeURIComponent(item.slug || "")}`;
    link.hidden = !item.published || !item.slug;
  }

  $("#item-form").addEventListener("input", (event) => {
    const item = selected();
    const field = event.target;
    if (!item || !field.name || field.closest(".media-grid")) return;
    if (field.type === "checkbox") item[field.name] = field.checked;
    else if (field.name === "colors") item.colors = field.value.split(",").map((c) => c.trim()).filter(Boolean);
    else if (field.name === "price") item.price = field.value.trim() === "" ? null : field.value;
    else item[field.name] = field.value;
    if (field.name === "title") {
      $("#editor-title").textContent = field.value || "New item";
      // A new item's address follows its name until it is first shown in the shop.
      if (!item.published || !item.slug) item.slug = "";
    }
    renderList();
    queueSave();
  });

  $("#new-item").addEventListener("click", () => {
    const item = {
      id: crypto.randomUUID().slice(0, 12),
      slug: "",
      title: "New print",
      summary: "",
      description: "",
      price: null,
      priceNote: "",
      category: "",
      material: "",
      colors: [],
      size: "",
      printTime: "",
      status: "available",
      featured: false,
      published: false,
      media: [],
    };
    catalog.items.unshift(item);
    select(item.id);
    queueSave();
    const title = $("#item-form").elements.title;
    title.focus();
    title.select();
  });

  $("#delete-item").addEventListener("click", () => {
    const item = selected();
    if (!item) return;
    if (!confirm(`Delete “${item.title}”? Its photos and videos are removed the next time you tidy up storage.`)) return;
    catalog.items = catalog.items.filter((entry) => entry.id !== item.id);
    selectedId = catalog.items[0]?.id ?? null;
    renderList();
    renderEditor();
    save();
  });

  // ---- Media --------------------------------------------------------------------------

  let dragIndex = null;

  function moveMedia(from, to) {
    const item = selected();
    if (!item || to < 0 || to >= item.media.length || from === to) return;
    const [moved] = item.media.splice(from, 1);
    item.media.splice(to, 0, moved);
    renderMedia();
    renderList();
    queueSave();
  }

  function renderMedia() {
    const item = selected();
    const grid = $("#media-grid");
    grid.replaceChildren(
      ...item.media.map((media, index) => {
        const isVideo = media.type === "video";
        const preview = isVideo
          ? media.poster
            ? el("img", { src: mediaUrl(media.poster), alt: "" })
            : el("video", { src: mediaUrl(media.key), muted: true, preload: "metadata" })
          : el("img", { src: mediaUrl(media.thumb ?? media.key), alt: "", loading: "lazy" });
        const tile = el(
          "li",
          { class: `media-tile${index === 0 ? " is-cover" : ""}`, draggable: "true" },
          el(
            "div",
            { class: "media-pic" },
            preview,
            isVideo ? el("span", { class: "kind", text: "▶ Video" }) : null,
            index === 0 ? el("span", { class: "kind cover", text: "Cover" }) : null,
          ),
          el("input", {
            class: "alt",
            value: media.alt || "",
            placeholder: isVideo ? "What's printing? (optional)" : "Describe the photo (optional)",
            "aria-label": "Description",
            maxLength: 200,
          }),
          isVideo
            ? el(
                "label",
                { class: "check small" },
                el("input", { type: "checkbox", checked: media.timelapse !== false, class: "tl-toggle" }),
                " Show in Time-lapses",
              )
            : null,
          el(
            "div",
            { class: "tile-actions" },
            el("button", { type: "button", class: "mini", "data-act": "left", "aria-label": "Move earlier", text: "←", disabled: index === 0 }),
            el("button", {
              type: "button",
              class: "mini",
              "data-act": "right",
              "aria-label": "Move later",
              text: "→",
              disabled: index === item.media.length - 1,
            }),
            index === 0 ? null : el("button", { type: "button", class: "mini wide", "data-act": "cover", text: "Make cover" }),
            el("button", { type: "button", class: "mini bad", "data-act": "remove", "aria-label": "Remove", text: "Remove" }),
          ),
        );
        tile.addEventListener("click", (event) => {
          const act = event.target.closest("[data-act]")?.dataset.act;
          if (act === "left") moveMedia(index, index - 1);
          if (act === "right") moveMedia(index, index + 1);
          if (act === "cover") moveMedia(index, 0);
          if (act === "remove") {
            item.media.splice(index, 1);
            renderMedia();
            renderList();
            queueSave();
          }
        });
        $(".alt", tile).addEventListener("input", (event) => {
          media.alt = event.target.value;
          queueSave();
        });
        $(".tl-toggle", tile)?.addEventListener("change", (event) => {
          media.timelapse = event.target.checked;
          queueSave();
        });
        tile.addEventListener("dragstart", (event) => {
          dragIndex = index;
          event.dataTransfer.effectAllowed = "move";
          tile.classList.add("dragging");
        });
        tile.addEventListener("dragend", () => tile.classList.remove("dragging"));
        tile.addEventListener("dragover", (event) => {
          if (dragIndex === null) return;
          event.preventDefault();
          tile.classList.add("drop-target");
        });
        tile.addEventListener("dragleave", () => tile.classList.remove("drop-target"));
        tile.addEventListener("drop", (event) => {
          if (dragIndex === null) return;
          event.preventDefault();
          event.stopPropagation();
          tile.classList.remove("drop-target");
          const from = dragIndex;
          dragIndex = null;
          moveMedia(from, index);
        });
        return tile;
      }),
    );
  }

  // Photos: turned the right way up (EXIF), shrunk to PHOTO_EDGE as a JPEG, plus a small WebP
  // thumbnail for the grid. GIFs go up as they are so they keep moving.
  async function preparePhoto(file) {
    if (file.type === "image/gif") return { full: file, name: file.name };
    let bitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      throw new Error("This browser can't read that photo. Save it as JPG or PNG and try again.");
    }
    const draw = (edge, type, quality) => {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
    };
    const base = file.name.replace(/\.[^.]+$/, "") || "photo";
    const full = await draw(PHOTO_EDGE, "image/jpeg", 0.86);
    const thumb = await draw(THUMB_EDGE, "image/webp", 0.8);
    const info = { width: bitmap.width, height: bitmap.height };
    bitmap.close?.();
    return { full, name: `${base}.jpg`, thumb, thumbName: `${base}-thumb.webp`, info };
  }

  // Videos go up untouched. The poster is a frame near the end, so it shows the finished
  // print rather than an empty bed.
  function videoPoster(file) {
    return new Promise((resolve) => {
      const video = document.createElement("video");
      const url = URL.createObjectURL(file);
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        URL.revokeObjectURL(url);
        resolve(value);
      };
      setTimeout(() => finish(null), 15000);
      video.muted = true;
      video.preload = "auto";
      video.playsInline = true;
      video.addEventListener("error", () => finish(null));
      video.addEventListener("loadedmetadata", () => {
        const end = Number.isFinite(video.duration) ? video.duration : 0;
        video.currentTime = Math.max(0, end - Math.min(0.5, end * 0.05));
      });
      video.addEventListener("seeked", () => {
        if (!video.videoWidth) return finish(null);
        const scale = Math.min(1, POSTER_EDGE / Math.max(video.videoWidth, video.videoHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) => finish({ blob, width: video.videoWidth, height: video.videoHeight, duration: video.duration }),
          "image/jpeg",
          0.85,
        );
      });
      video.src = url;
    });
  }

  function send(method, url, body, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(method, url);
      if (body?.type) xhr.setRequestHeader("content-type", body.type);
      xhr.upload.onprogress = (event) => event.lengthComputable && onProgress?.(event.loaded);
      xhr.onload = () => {
        let parsed = {};
        try {
          parsed = JSON.parse(xhr.responseText);
        } catch {}
        if (xhr.status === 401) showLogin();
        if (xhr.status >= 200 && xhr.status < 300) resolve(parsed);
        else reject(new Error(parsed.error || `Upload failed (${xhr.status})`));
      };
      xhr.onerror = () => reject(new Error("Network problem"));
      xhr.send(body);
    });
  }

  async function uploadBlob(blob, name, onProgress) {
    if (blob.size <= PART) {
      const result = await send("PUT", `/api/admin/upload?name=${encodeURIComponent(name)}`, blob, onProgress);
      return result.key;
    }
    const start = await api("/upload/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, type: blob.type, size: blob.size }),
    });
    const parts = [];
    const total = Math.ceil(blob.size / PART);
    try {
      for (let index = 0; index < total; index += 1) {
        const chunk = blob.slice(index * PART, Math.min(blob.size, (index + 1) * PART));
        const query = `key=${encodeURIComponent(start.key)}&uploadId=${encodeURIComponent(start.uploadId)}&part=${index + 1}`;
        let attempt = 0;
        for (;;) {
          try {
            parts.push(await send("PUT", `/api/admin/upload/part?${query}`, chunk, (loaded) => onProgress?.(index * PART + loaded)));
            break;
          } catch (error) {
            attempt += 1;
            if (attempt >= 3) throw error;
            await new Promise((r) => setTimeout(r, 1500 * attempt));
          }
        }
      }
      await api("/upload/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: start.key, uploadId: start.uploadId, parts }),
      });
    } catch (error) {
      api("/upload/abort", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: start.key, uploadId: start.uploadId }),
      }).catch(() => {});
      throw error;
    }
    return start.key;
  }

  const size = (bytes) => (bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes > 1e6 ? `${(bytes / 1e6).toFixed(0)} MB` : `${Math.ceil(bytes / 1e3)} KB`);

  async function uploadFile(file, item) {
    const isVideo = file.type.startsWith("video/") || /\.(mp4|m4v|mov|webm)$/i.test(file.name);
    const isImage = file.type.startsWith("image/");
    const bar = el("progress", { max: 100, value: 0 });
    const label = el("span", { class: "up-label", text: `${file.name} · ${size(file.size)}` });
    const state = el("span", { class: "up-state muted", text: isVideo ? "Reading video…" : "Preparing…" });
    const row = el("li", {}, label, bar, state);
    $("#uploads").append(row);
    activeUploads += 1;
    try {
      if (!isVideo && !isImage) throw new Error("Only photos and videos.");
      let entry;
      if (isImage) {
        const photo = await preparePhoto(file);
        const totalBytes = photo.full.size + (photo.thumb?.size ?? 0);
        state.textContent = "Uploading…";
        const key = await uploadBlob(photo.full, photo.name, (loaded) => (bar.value = (loaded / totalBytes) * 100));
        const thumb = photo.thumb
          ? await uploadBlob(photo.thumb, photo.thumbName, (loaded) => (bar.value = ((photo.full.size + loaded) / totalBytes) * 100))
          : undefined;
        entry = { key, type: "image", thumb, alt: "", ...photo.info };
      } else {
        const poster = await videoPoster(file);
        state.textContent = "Uploading…";
        const type = file.type || (/\.mov$/i.test(file.name) ? "video/quicktime" : "video/mp4");
        const blob = file.type ? file : new Blob([file], { type });
        const key = await uploadBlob(blob, file.name, (loaded) => (bar.value = (loaded / file.size) * 100));
        let posterKey;
        if (poster?.blob) posterKey = await uploadBlob(poster.blob, `${file.name.replace(/\.[^.]+$/, "")}-poster.jpg`);
        entry = {
          key,
          type: "video",
          poster: posterKey,
          alt: "",
          timelapse: true,
          width: poster?.width,
          height: poster?.height,
          duration: poster?.duration,
        };
        if (!poster) state.dataset.warn = "This browser couldn't play the video, so it has no cover frame. MP4 (H.264) plays everywhere.";
      }
      item.media.push(entry);
      if (selected()?.id === item.id) renderMedia();
      renderList();
      bar.value = 100;
      state.textContent = state.dataset.warn || "Done";
      row.classList.add(state.dataset.warn ? "warn" : "done");
      if (!state.dataset.warn) setTimeout(() => row.remove(), 2500);
      save();
    } catch (error) {
      state.textContent = error.message;
      row.classList.add("failed");
    } finally {
      activeUploads -= 1;
    }
  }

  async function addFiles(files) {
    const item = selected();
    if (!item) return;
    // Two at a time: quick for a handful of photos, and one big video doesn't block the rest.
    const queue = [...files];
    const worker = async () => {
      while (queue.length) await uploadFile(queue.shift(), item);
    };
    await Promise.all([worker(), worker()]);
  }

  const drop = $("#drop");
  drop.addEventListener("click", () => $("#file-input").click());
  drop.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      $("#file-input").click();
    }
  });
  $("#file-input").addEventListener("change", (event) => {
    addFiles(event.target.files);
    event.target.value = "";
  });
  for (const type of ["dragenter", "dragover"]) {
    drop.addEventListener(type, (event) => {
      if (dragIndex !== null) return;
      event.preventDefault();
      drop.classList.add("over");
    });
  }
  for (const type of ["dragleave", "drop"]) drop.addEventListener(type, () => drop.classList.remove("over"));
  drop.addEventListener("drop", (event) => {
    if (dragIndex !== null) return;
    event.preventDefault();
    addFiles(event.dataTransfer.files);
  });
  // A file dropped anywhere else on the editor still lands on the item, not in a new tab.
  $("#editor").addEventListener("dragover", (event) => dragIndex === null && event.dataTransfer.types.includes("Files") && event.preventDefault());
  $("#editor").addEventListener("drop", (event) => {
    if (dragIndex !== null || !event.dataTransfer.files.length) return;
    event.preventDefault();
    addFiles(event.dataTransfer.files);
  });
  // Paste a screenshot or photo straight in.
  document.addEventListener("paste", (event) => {
    if ($("#tab-items").hidden || !selected()) return;
    const files = [...(event.clipboardData?.files ?? [])];
    if (files.length) addFiles(files);
  });

  // ---- Orders -------------------------------------------------------------------------

  const ORDER_LABELS = {
    new: "New",
    replied: "Replied",
    printing: "Printing",
    shipped: "Shipped",
    received: "Received",
    claim: "Claim",
    done: "Done",
    declined: "Declined",
    retired: "Retired",
  };
  const EMAIL_KINDS = ["printing", "shipped", "received", "claim"];
  const CLOSED = ["done", "declined", "retired"];
  const ORDER_FILTERS = [
    ["open", "Open"],
    ["paid", "Paid"],
    ["unpaid", "Not paid"],
    ["all", "All"],
    ...Object.entries(ORDER_LABELS),
  ];
  const fmtMoney = (value, currency) => {
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency: currency || catalog.settings.currency || "USD" }).format(value);
    } catch {
      return `${value} ${currency}`;
    }
  };

  async function loadOrders() {
    refreshEmailUsage();
    try {
      const result = await api("/orders");
      orders = result.orders;
      renderOrders();
    } catch (error) {
      $("#orders-empty").hidden = false;
      $("#orders-empty").textContent = error.message;
    }
  }

  function renderOrders() {
    const count = orders.filter((order) => order.status === "new" || order.status === "claim").length;
    $("#new-count").hidden = !count;
    $("#new-count").textContent = String(count);
    const filters = $("#order-filters");
    filters.replaceChildren(
      ...ORDER_FILTERS.map(([value, label]) => {
        const chip = el("button", { type: "button", class: `chip${orderFilter === value ? " on" : ""}`, "aria-pressed": String(orderFilter === value), text: label });
        chip.addEventListener("click", () => {
          orderFilter = value;
          renderOrders();
        });
        return chip;
      }),
    );
    const shown = orders.filter((order) => {
      if (orderFilter === "all") return true;
      if (orderFilter === "open") return !CLOSED.includes(order.status);
      if (orderFilter === "paid") return Boolean(order.paid);
      if (orderFilter === "unpaid") return !order.paid && order.status !== "declined";
      return order.status === orderFilter;
    });
    $("#orders-empty").hidden = shown.length > 0;
    $("#orders-empty").textContent = orders.length ? "Nothing here with that filter." : "No requests yet. They show up here when someone sends the form on the shop.";
    $("#orders").replaceChildren(...shown.map(orderCard));
  }

  function orderCard(order) {
    const status = el(
      "select",
      { "aria-label": "Status" },
      ...Object.entries(ORDER_LABELS).map(([value, label]) => el("option", { value, text: label, selected: order.status === value })),
    );
    const note = el("textarea", { rows: 2, placeholder: "Private note (price quoted, paid, shipped…)" });
    note.value = order.note || "";
    const update = async (change) => {
      try {
        const result = await api(`/orders/${order.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(change) });
        const { emailError, ...saved } = result;
        for (const key of Object.keys(order)) if (!(key in saved)) delete order[key];
        Object.assign(order, saved);
        renderOrders();
        const kind = change.claimDecision ? "claim" : change.status || change.resendEmail;
        if (emailError) setSaveState(emailError, "error");
        else if (kind && saved.emails?.[kind]) {
          const info = saved.emails[kind];
          setSaveState(
            info.at ? `Emailed ${saved.email} about ${saved.number}.` : `Daily email limit reached: the email to ${saved.email} is queued.`,
            info.at ? "ok" : "error",
          );
          refreshEmailUsage();
        }
      } catch (error) {
        alertBox(error.message);
      }
    };
    status.addEventListener("change", () => update({ status: status.value }));
    note.addEventListener("change", () => update({ note: note.value }));
    const remove = el("button", { type: "button", class: "mini bad", text: "Delete" });
    remove.addEventListener("click", async () => {
      if (!confirm(`Delete the request ${order.number || ""} for good? Its claim photos go too.`)) return;
      await api(`/orders/${order.id}`, { method: "DELETE" });
      orders = orders.filter((entry) => entry.id !== order.id);
      renderOrders();
    });
    const when = new Date(order.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    const payUrl = order.payToken ? `${location.origin}/pay/${order.id}?t=${order.payToken}` : "";
    const copy = el("button", { type: "button", class: "mini", text: "Copy pay link" });
    copy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(payUrl).catch(() => prompt("Pay link", payUrl));
      copy.textContent = "Copied";
      setTimeout(() => (copy.textContent = "Copy pay link"), 1500);
    });
    const quote = el("input", { class: "quote", inputmode: "decimal", placeholder: "Price", "aria-label": "Total price for this order" });
    quote.value = order.amount ?? "";
    quote.addEventListener("change", () => update({ amount: quote.value.trim() }));
    let payment;
    if (order.paid) {
      payment = el(
        "div",
        { class: "payment paid" },
        el("strong", { text: `Paid ${fmtMoney(order.paid.amount, order.paid.currency || order.currency)} via ${order.paid.via === "kofi" ? "Ko-fi" : "PayPal"}` }),
        el("span", { class: "muted", text: ` · ${new Date(order.paid.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` }),
        el("p", {}, el("span", { class: "muted", text: "Transaction: " }), el("span", { class: "mono", text: order.paid.captureId || order.paid.transactionId || "" })),
        order.paid.matchedBy === "email" ? el("p", { class: "muted", text: "Matched by email and amount: the Ko-fi message had no order number." }) : null,
        order.paid.payerEmail ? el("p", {}, el("span", { class: "muted", text: "PayPal: " }), el("span", { class: "mono", text: `${order.paid.payerName ? `${order.paid.payerName} · ` : ""}${order.paid.payerEmail}` })) : null,
        order.paid.shipTo ? el("p", {}, el("span", { class: "muted", text: "Ship to: " }), el("span", { text: order.paid.shipTo })) : null,
      );
    } else {
      payment = el(
        "div",
        { class: "payment" },
        el("label", { class: "quote-label" }, "Total", quote),
        el("span", {
          class: "muted",
          text: order.payments?.length
            ? `Ko-fi: ${fmtMoney(order.payments.reduce((sum, p) => sum + Number(p.amount || 0), 0), order.currency)} received, not the full total yet.`
            : order.amount
              ? "Not paid yet."
              : "Add a total, then send them the pay link.",
        }),
        order.amount && payUrl ? copy : null,
      );
    }
    const item = order.itemId ? catalog.items.find((entry) => entry.id === order.itemId) : null;
    return el(
      "li",
      { class: `order${order.status === "new" || order.status === "claim" ? " is-new" : ""}` },
      el(
        "div",
        { class: "order-head" },
        el(
          "span",
          {},
          order.number ? el("span", { class: "order-number mono", text: order.number }) : null,
          el("strong", { text: order.name || "Details removed" }),
          order.paid ? el("span", { class: "paid-pill", text: "Paid" }) : null,
        ),
        el("span", { class: "muted", text: when }),
      ),
      order.contact ? el("p", { class: "order-contact" }, el("span", { class: "muted", text: "Contact: " }), el("span", { class: "mono", text: order.contact })) : null,
      lifecycleLine(order),
      el(
        "p",
        {},
        order.itemTitle
          ? el("span", {}, el("strong", { text: `${order.itemTitle} × ${order.quantity}` }), order.color ? el("span", { class: "muted", text: ` · ${order.color}` }) : null)
          : el("strong", { text: "Custom request" }),
        item ? el("button", { type: "button", class: "mini", text: "Open item", onclick: () => ((location.hash = "#items"), select(item.id)) }) : null,
      ),
      order.message ? el("blockquote", { text: order.message }) : null,
      payment,
      ...(order.claims ?? []).map((claim) => claimBox(order, claim, update)),
      emailLine(order, update),
      el("div", { class: "order-tools" }, status, note, remove),
    );
  }

  const shortDate = (iso) => new Date(iso).toLocaleDateString([], { dateStyle: "medium" });
  const keepDays = () => Number(catalog.settings.keepDetailsDays ?? 90);
  const addDays = (iso, days) => new Date(new Date(iso).getTime() + days * 86_400_000).toISOString();

  // Where the order is in its life: claim window, retired, details wiped.
  function lifecycleLine(order) {
    let text = "";
    if (order.scrubbedAt) text = `${ORDER_LABELS[order.status]} ${shortDate(order.retiredAt)}. The buyer's details were removed ${shortDate(order.scrubbedAt)}.`;
    else if (order.status === "received" && order.retireAt)
      text = `Delivered. The buyer can report a problem until ${shortDate(order.retireAt)}; after that it retires by itself.`;
    else if (CLOSED.includes(order.status) && order.retiredAt)
      text = `${ORDER_LABELS[order.status]} ${shortDate(order.retiredAt)}.${keepDays() ? ` The buyer's details are removed on ${shortDate(addDays(order.retiredAt, keepDays()))}.` : ""}`;
    return text ? el("p", { class: "lifecycle muted", text }) : null;
  }

  const CLAIM_STATES = {
    open: "Waiting for you",
    "approved-reprint": "Reprint approved",
    "approved-refund": "Refund approved",
    declined: "Declined",
  };

  // A buyer's reprint/refund claim: their photos and words, and the answer buttons while open.
  function claimBox(order, claim, update) {
    const photos = (claim.photos ?? []).map((key) =>
      el("a", { href: `/api/admin/${key}`, target: "_blank", rel: "noopener" }, el("img", { src: `/api/admin/${key}`, alt: "Photo from the buyer", loading: "lazy" })),
    );
    const head = el(
      "p",
      { class: "claim-head" },
      el("strong", { text: `Asks for a ${claim.kind}` }),
      el("span", { class: `claim-state is-${claim.state}`, text: CLAIM_STATES[claim.state] ?? claim.state }),
      el("span", { class: "muted", text: ` · ${shortTime(claim.at)}` }),
    );
    const parts = [head];
    if (claim.message) parts.push(el("blockquote", { text: claim.message }));
    if (photos.length) parts.push(el("div", { class: "claim-photos" }, ...photos));
    if (claim.reply) parts.push(el("p", {}, el("span", { class: "muted", text: "Your reply: " }), el("span", { text: claim.reply })));
    if (claim.state === "open") {
      const reply = el("textarea", { rows: 2, placeholder: "Optional message to the buyer (goes in the email)", "aria-label": "Message to the buyer" });
      const decide = (decision, question) => () => {
        if (question && !confirm(question)) return;
        update({ claimDecision: decision, claimReply: reply.value });
      };
      parts.push(
        reply,
        el(
          "div",
          { class: "claim-actions" },
          el("button", { type: "button", class: "button small", text: "Reprint it", onclick: decide("reprint") }),
          el("button", { type: "button", class: "button small", text: "Refund it", onclick: decide("refund", "Mark this claim as refunded? Send the refund from Ko-fi or PayPal yourself.") }),
          el("button", { type: "button", class: "button ghost small", text: "Decline", onclick: decide("decline", "Decline this claim? The order retires and the buyer is emailed.") }),
        ),
      );
    }
    return el("div", { class: `claim${claim.state === "open" ? " is-open" : ""}` }, ...parts);
  }

  const shortTime = (iso) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

  // Counts against Resend's free allowance, and the "time to upgrade" note.
  function renderEmailUsage() {
    const email = catalog.email;
    const note = $("#upgrade-note");
    note.hidden = !email?.notice;
    if (email?.notice) {
      note.dataset.level = email.notice.level;
      note.textContent = `${email.notice.text}${email.resumesAt ? ` Waiting emails start going out again around ${shortTime(email.resumesAt)}.` : ""}`;
    }
    $("#email-usage").textContent =
      email?.ready && email.daily
        ? `Sent today: ${email.today} of ${email.daily}. This month: ${email.month} of ${email.monthly.toLocaleString()}.${email.lastMonth !== null ? ` Last month: ${email.lastMonth}.` : ""}${email.queued ? ` Waiting: ${email.queued}.` : ""}`
        : "";
  }

  async function refreshEmailUsage() {
    try {
      const fresh = await api("/catalog");
      catalog.email = fresh.email;
      renderEmailUsage();
    } catch {}
  }

  // Which update emails went out, a tracking box for the Shipped email, and "send again".
  function emailLine(order, update) {
    if (!order.email) return null;
    const label = (kind) => ({ printing: "Printing", shipped: "Shipped", received: "Delivered", claim: "Claim answer" })[kind] ?? kind;
    const sent = EMAIL_KINDS.filter((kind) => order.emails?.[kind]).map((kind) => {
      const info = order.emails[kind];
      if (info.at) return `${label(kind)} email sent ${shortTime(info.at)}`;
      if (info.queuedAt) return `${label(kind)} email waiting for the daily limit${info.resumesAt ? ` (goes out around ${shortTime(info.resumesAt)})` : ""}`;
      return `${label(kind)} email failed${info.error ? `: ${info.error}` : ""}`;
    });
    const tracking = el("input", { class: "tracking", placeholder: "Tracking number or link (goes in the Shipped email)", "aria-label": "Tracking" });
    tracking.value = order.trackingNote || "";
    tracking.addEventListener("change", () => update({ trackingNote: tracking.value }));
    const again = ["printing", "shipped", "received"].includes(order.status) && (order.emails?.[order.status]?.at || order.emails?.[order.status]?.failedAt)
      ? el("button", { type: "button", class: "mini", text: "Send again", onclick: () => update({ resendEmail: order.status }) })
      : null;
    return el(
      "div",
      { class: "email-line" },
      el("span", { class: "muted", text: sent.length ? `✉ ${sent.join(" · ")}` : catalog.email?.ready ? "✉ Switch to Printing to email them." : "✉ Email isn't set up yet, so no updates go out." }),
      again,
      order.status === "printing" || order.status === "shipped" ? tracking : null,
    );
  }

  function alertBox(message) {
    setSaveState(message, "error");
  }

  // ---- Settings -----------------------------------------------------------------------

  function renderSettings() {
    const form = $("#settings-form");
    renderEmailUsage();
    $("#email-state").textContent = catalog.email?.ready
      ? `Sending from ${catalog.email.from}. Replies go to the contact email below, if you set one.`
      : "Not connected yet. Add RESEND_API_KEY and PRINTS_EMAIL_FROM to the site (see prints/README.md). Until then orders still work, but nobody gets an email.";
    $("#paypal-state").textContent = catalog.paypal?.ready
      ? `Connected to PayPal${catalog.paypal.sandbox ? " (sandbox: test payments only)" : ""}. Every order number goes to PayPal as the Invoice ID.`
      : "Not connected (that's fine while Ko-fi is on). Add PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET later to offer PayPal too; see prints/README.md.";
    for (const [key, value] of Object.entries(catalog.settings)) {
      const field = form.elements[key];
      if (!field) continue;
      if (field.type === "checkbox") field.checked = value !== false;
      else field.value = value ?? "";
    }
  }

  $("#settings-form").addEventListener("input", (event) => {
    const field = event.target;
    if (!field.name) return;
    catalog.settings[field.name] = field.type === "checkbox" ? field.checked : field.value;
    queueSave();
  });

  $("#cleanup").addEventListener("click", async () => {
    const status = $("#cleanup-status");
    status.textContent = "Looking…";
    try {
      const result = await api("/media/cleanup", { method: "POST" });
      status.textContent = result.removed ? `Removed ${result.removed} files (${size(result.bytes)}).` : "Nothing to remove.";
    } catch (error) {
      status.textContent = error.message;
    }
  });

  // ---- Start --------------------------------------------------------------------------

  async function start() {
    try {
      catalog = await api("/catalog");
    } catch {
      showLogin();
      return;
    }
    $("#login").hidden = true;
    $("#tabs").hidden = false;
    $("#sign-out").hidden = false;
    selectedId = selectedId ?? catalog.items[0]?.id ?? null;
    renderList();
    renderEditor();
    renderSettings();
    showTab();
    // The orders badge, without waiting for the tab to open.
    api("/orders")
      .then((result) => {
        orders = result.orders;
        renderOrders();
      })
      .catch(() => {});
  }
  start();
})();
