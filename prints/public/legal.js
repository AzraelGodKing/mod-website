// Privacy and Terms pages: fill in the shop's name and contact email from Shop settings.
(async () => {
  document.getElementById("year").textContent = String(new Date().getFullYear());
  try {
    const shop = await (await fetch("/api/shop")).json();
    const name = shop.settings?.name;
    if (name) {
      for (const node of document.querySelectorAll("[data-shop-name]")) node.textContent = name;
      document.title = document.title.replace(/· .*$/, `· ${name}`);
    }
    const days = (value, fallback) => (Number.isInteger(value) && value >= 0 ? value : fallback);
    const claim = days(shop.settings?.claimDays, 14);
    const keep = days(shop.settings?.keepDetailsDays, 90);
    for (const node of document.querySelectorAll("[data-claim-days]")) node.textContent = String(claim);
    for (const node of document.querySelectorAll("[data-keep-days]")) {
      // 0 means details are kept until deleted by hand.
      if (keep === 0) node.closest("li").replaceChildren("Your details stay until I delete the order or you ask me to.");
      else node.textContent = String(keep);
    }
    const email = shop.settings?.contactEmail;
    if (email) {
      for (const node of document.querySelectorAll("[data-contact]")) {
        const link = document.createElement("a");
        link.href = `mailto:${email}`;
        link.textContent = email;
        node.replaceChildren("Questions, or want your details deleted? Email ", link, ", or use the ", Object.assign(document.createElement("a"), { href: "/#request", textContent: "request form" }), ".");
      }
    }
  } catch {}
})();
