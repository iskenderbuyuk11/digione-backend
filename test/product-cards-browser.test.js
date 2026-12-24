import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const origin = "https://cards.test";
const root = fileURLToPath(new URL("../../frontend/", import.meta.url));
const playwright = process.env.DIGIONE_PLAYWRIGHT_PATH;
const chrome = process.env.DIGIONE_CHROME_PATH;
const shots = process.env.DIGIONE_QA_SCREENSHOTS;

test(
  "Store cards: full-bleed art, inline purchases, favorites and variant navigation",
  { skip: !playwright || !chrome, timeout: 60000 },
  async () => {
    const { chromium } = createRequire(import.meta.url)(playwright);
    const browser = await chromium.launch({
      executablePath: chrome,
      headless: true,
    });
    try {
      const source = await fs.readFile(path.join(root, "index.html"), "utf8");
      const css = source.match(/<link\b[^>]*stylesheet[^>]*>/gi).join("");
      const section = source.match(
        /<section\s+class="dg-deals"[\s\S]*?<\/section>/,
      )[0];
      const template = `<!doctype html><html lang="az" data-theme="dark"><head>
      <meta charset="utf-8">${css}<script src="/assets/js/products.js" defer></script>
      </head><body style="margin:0"><main>${section}</main></body></html>`;
      const page = await browser.newPage({ reducedMotion: "reduce" });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === "/")
          return route.fulfill({ contentType: "text/html", body: template });
        if (!url.pathname.startsWith("/assets/"))
          return route.fulfill({ body: "Destination" });
        const file = path.resolve(root, "." + url.pathname);
        if (!file.startsWith(root)) return route.abort();
        await route.fulfill({ path: file }).catch(() => route.abort());
      });
      await page.addInitScript(() => {
        window.DigioneProducts = [
          {
            id: "steam",
            name: "Steam Wallet 20 USD",
            region: "ABŞ",
            price: 34.9,
            oldPrice: 39.9,
          },
          {
            id: "pubg",
            name: "PUBG Mobile · 660 UC",
            requiresPlayerId: true,
            price: 15.99,
            oldPrice: 19.99,
          },
          {
            id: "valorant",
            name: "Valorant Points",
            region: "Türkiyə",
            variants: [{ sku: "TR", price: 158.99 }],
            price: 158.99,
            oldPrice: 199.99,
          },
          {
            id: "roblox",
            name: "Roblox Premium 1000 Robux",
            price: 19.95,
            oldPrice: 22,
            inStock: false,
          },
        ].map((p) => ({
          active: true,
          image: p.id,
          showOnHome: true,
          delivery: "automatic",
          inStock: true,
          ...p,
        }));
        window.DigioneApi = {
          session: async () => ({ id: "qa" }),
          request: async () => ({ ids: [] }),
        };
        window.DigioneCartSync = {
          ready: async () => {},
          flush: async () => {
            sessionStorage.setItem(
              "cart",
              JSON.stringify(window.DigioneShop.getCart()),
            );
          },
        };
      });
      await page.goto(origin);
      const grid = page.locator("[data-product-grid]");
      const cards = grid.locator(".dg-product-card");
      assert.equal(await cards.count(), 4);
      assert.equal(
        await page
          .locator(
            '[data-product-dialog],[data-shop-action="quick"],.qb-dialog',
          )
          .count(),
        0,
      );
      assert.equal(await cards.last().locator("button:disabled").count(), 2);
      await page.evaluate(() => document.fonts.ready);
      for (const width of [320, 360, 390, 768, 1024, 1280, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        for (const card of await cards.all()) {
          const fits = await card.evaluate(async (el) => {
            const img = el.querySelector(".dg-product-card__art img");
            await img.decode();
            const [a, b] = el.querySelectorAll(
              ".dg-product-card__actions button",
            );
            const rect = img.getBoundingClientRect();
            const box = (selector) =>
              el.querySelector(selector).getBoundingClientRect();
            const stock = box(".dg-product-card__stock");
            const discount = box(".dg-product-card__discount");
            const price = box(".dg-product-card__prices strong");
            const cart = a.getBoundingClientRect();
            return (
              Math.abs(rect.width / rect.height - 1.6) < 0.02 &&
              getComputedStyle(img).objectFit === "cover" &&
              stock.top - rect.top <= 13 &&
              stock.left - rect.left <= 13 &&
              stock.right < box(".dg-product-card__tools").left &&
              discount.left > box("h3").right &&
              Math.abs(discount.top - box("h3").top) < 1 &&
              price.right < cart.left &&
              price.bottom > cart.top &&
              price.top < cart.bottom &&
              [a, b].every(
                (button) =>
                  !button.textContent.trim() &&
                  button.title &&
                  button.getAttribute("aria-label") &&
                  button.querySelector("svg").getBoundingClientRect().width > 0,
              ) &&
              a.offsetTop === b.offsetTop &&
              a.scrollWidth <= a.clientWidth + 1 &&
              b.scrollWidth <= b.clientWidth + 1 &&
              el.scrollWidth <= el.clientWidth + 1
            );
          });
          assert.ok(fits, "Card layout at " + width);
        }
        if (shots && [320, 390, 1280].includes(width))
          await grid.screenshot({
            path: path.join(shots, "cards-" + width + ".png"),
          });
      }
      await page.evaluate(
        () => (document.documentElement.dataset.theme = "light"),
      );
      if (shots)
        await grid.screenshot({ path: path.join(shots, "cards-light.png") });
      const first = cards.first();
      await page.evaluate(() => {
        window.DigioneShop.renderGrid(
          document.querySelector("[data-product-grid]"),
          window.DigioneShop.products.map((item, i) =>
            i
              ? item
              : {
                  ...item,
                  image: "/assets/brands/digione-logo-original.png",
                },
          ),
        );
      });
      const art = first.locator(".dg-product-card__art img");
      await art.evaluate((img) => img.decode());
      assert.equal(await art.count(), 1);
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        assert.ok(
          await art.evaluate((img) => {
            const frame = img.closest(".dg-product-card__media");
            const style = getComputedStyle(img);
            return (
              img.naturalWidth === img.naturalHeight &&
              img.clientWidth === frame.clientWidth &&
              img.clientHeight === frame.clientHeight &&
              style.objectFit === "cover" &&
              style.objectPosition === "50% 50%"
            );
          }),
          "Square artwork covers the whole frame at " + width,
        );
      }
      const buy = first.locator('[data-shop-action="buy"]');
      const color = await buy.evaluate(
        (b) => getComputedStyle(b).backgroundColor,
      );
      await buy.hover();
      assert.notEqual(
        await buy.evaluate((b) => getComputedStyle(b).backgroundColor),
        color,
      );
      const favorite = first.locator('[data-shop-action="favorite"]');
      await favorite.click();
      await first.locator('[aria-pressed="true"]').waitFor();
      await first.locator('[data-shop-action="add"]').click();
      await first.locator(".is-added").waitFor();
      assert.deepEqual(
        await page.evaluate(() => window.DigioneShop.getCart()),
        { steam: 1 },
      );
      await first.locator('[data-shop-action="buy"]').click();
      await page.waitForURL(origin + "/checkout");
      assert.equal(
        await page.evaluate(() => sessionStorage.getItem("cart")),
        '{"steam":2}',
      );
      for (const id of ["pubg", "valorant"]) {
        await page.goto(origin);
        await grid
          .locator(`[data-product-id="${id}"][data-shop-action="buy"]`)
          .click();
        await page.waitForURL(origin + "/product/" + id);
      }
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  },
);
