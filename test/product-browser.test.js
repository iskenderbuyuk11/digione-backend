import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url),
  root = fileURLToPath(new URL("../../frontend/", import.meta.url));
const playwright = process.env.DIGIONE_PLAYWRIGHT_PATH,
  chrome = process.env.DIGIONE_CHROME_PATH;
const origin = "https://pdp.test";
const mime = {
  ".css": "text/css",
  ".js": "application/javascript",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};
test(
  "Product detail in Chromium: SKU, family IDs, gallery, tabs, cart, reviews and responsive layout",
  { skip: !playwright || !chrome, timeout: 90000 },
  async () => {
    const { chromium } = require(playwright);
    const browser = await chromium.launch({
      executablePath: chrome,
      headless: true,
      args: [
        "--disable-background-networking",
        "--disable-component-update",
        "--no-first-run",
      ],
    });
    try {
      const template = (
        await fs.readFile(path.join(root, "pages/product.html"), "utf8")
      )
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
        .replace('<html lang="az">', '<html lang="az" data-theme="dark">')
        .replace(
          "</head>",
          ["category-ui.js", "products.js", "product-page.js"]
            .map((f) => `<script src="/assets/js/${f}" defer></script>`)
            .join("") + "</head>",
        );
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 960 },
        reducedMotion: "reduce",
        serviceWorkers: "block",
      });
      await ctx.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname.startsWith("/product/"))
          return route.fulfill({ contentType: "text/html", body: template });
        if (url.pathname === "/checkout" || url.pathname === "/login")
          return route.fulfill({
            contentType: "text/html",
            body: "<h1>QA destination</h1>",
          });
        const file = path.resolve(root, "." + url.pathname);
        if (
          !file.startsWith(path.resolve(root) + path.sep) ||
          !mime[path.extname(file)]
        )
          return route.fulfill({ status: 404, body: "" });
        try {
          return route.fulfill({
            contentType: mime[path.extname(file)],
            body: await fs.readFile(file),
          });
        } catch {
          return route.fulfill({ status: 404, body: "" });
        }
      });
      await ctx.addInitScript(() => {
        const base = {
          active: true,
          categoryId: "cat",
          categoryPath: ["cat", "parent"],
          price: 10,
          oldPrice: 12,
          image: "steam",
          inStock: true,
          delivery: "automatic",
          description: "Sınaq məhsulunun təsviri",
          instructions: "Kodu platformada aktivləşdir.",
          refundPolicy: "Sınaq geri ödəniş qaydası",
          bonus: 3,
          salesCount: 4,
        };
        const p = {
          ...base,
          id: "qa",
          name: "Steam Wallet — Test məhsulu",
          url: "/product/qa",
          gallery: ["pubg", "valorant"],
          variants: [
            {
              sku: "USD 10",
              name: "10 USD",
              price: 10,
              oldPrice: 12,
              region: "ABŞ",
              currency: "USD",
              image: "/assets/brands/digione-logo-original.png",
              bonus: 5,
              inStock: true,
            },
            {
              sku: "EUR 20",
              name: "20 EUR",
              price: 19,
              oldPrice: 20,
              region: "Avropa",
              currency: "EUR",
              image: "valorant",
              bonus: 15,
              inStock: true,
            },
            {
              sku: "none",
              name: "Stokda olmayan",
              price: 25,
              oldPrice: 25,
              inStock: false,
            },
          ],
        };
        const fam1 = {
          ...base,
          id: "fam1",
          name: "PUBG Mobile 60 UC",
          url: "/product/fam1",
          familySlug: "pubg",
          variantLabel: "60 UC",
          price: 2,
          oldPrice: 2,
          image: "pubg",
        };
        const fam2 = {
          ...fam1,
          id: "fam2",
          name: "PUBG Mobile 325 UC",
          url: "/product/fam2",
          variantLabel: "325 UC",
          price: 8,
          oldPrice: 8,
        };
        const other = {
          ...base,
          id: "other",
          name: "Roblox test",
          url: "/product/other",
          image: "roblox",
          categoryId: "other-cat",
          categoryPath: ["other-cat", "parent"],
        };
        const similar = {
          ...base,
          id: "similar",
          name: "Steam test kartı",
          url: "/product/similar",
        };
        const together = {
          ...other,
          id: "together",
          name: "Valorant test kartı",
          url: "/product/together",
          image: "valorant",
        };
        const game = {
          ...base,
          id: "game",
          name: "Oyunçu ID testi",
          url: "/product/game",
          game: "pubg-mobile",
          requiresPlayerId: true,
        };
        window.DigioneProducts = [
          p,
          fam1,
          fam2,
          other,
          similar,
          together,
          game,
        ];
        window.DigioneCategories = [
          {
            id: "cat",
            name: "Rəqəmsal kartlar",
            active: true,
            url: "/category/cards",
          },
          {
            id: "parent",
            name: "Oyunlar",
            active: true,
            url: "/category/games",
          },
          {
            id: "other-cat",
            name: "Digər",
            active: true,
            url: "/category/other",
          },
        ];
        window.DigioneSite = { home: [] };
        window.DigioneBonus = { active: true, percent: 2 };
        window.DigioneCommunityData = {
          faq: [
            { question: "Kodu necə alıram?", answer: "Hesabda.", active: true },
          ],
        };
        window.__calls = [];
        window.__fav = [];
        window.__verified = false;
        window.__failCart = false;
        window.DigioneApi = {
          session: async () =>
            sessionStorage.getItem("guest") === "1" ? null : { id: "qa-user" },
          request: async (endpoint, opts = {}) => {
            window.__calls.push({ endpoint, body: opts.body });
            if (endpoint.startsWith("products/")) {
              const id = decodeURIComponent(endpoint.split("/")[1]),
                product = window.DigioneProducts.find((x) => x.id === id);
              if (!product) throw Error("Məhsul tapılmadı");
              return {
                product,
                categories: window.DigioneCategories.filter((c) =>
                  product.categoryPath.includes(c.id),
                ),
                reviews:
                  product.id === "qa"
                    ? [
                        {
                          name: "QA müştəri",
                          rating: 5,
                          text: "Sınaq rəyi",
                          purchaseVerification: { verified: true },
                        },
                      ]
                    : [],
                rating: product.id === "qa" ? 5 : null,
                related: [similar],
                together: [together],
                familyVariants: product.familySlug
                  ? [fam1, fam2].map((f) => ({
                      ...f,
                      sku: f.id,
                      productId: f.id,
                      name: f.variantLabel,
                    }))
                  : [],
              };
            }
            if (endpoint === "customer/favorites/merge")
              return { ids: window.__fav };
            if (endpoint.startsWith("customer/favorites/")) return {};
            return {};
          },
        };
        window.DigioneCartSync = {
          ready: async () => {},
          flush: async () => {
            await new Promise((r) => setTimeout(r, 130));
            if (window.__failCart) throw Error("QA cart sync error");
          },
        };
        window.DigioneNotify = { show() {} };
        window.DigioneGame = {
          current: () => ({ verified: window.__verified }),
          orderAccount: () => {
            if (!window.__verified) throw Error("ID");
          },
          mountLookup: (el) => {
            el.textContent = "QA ID yoxlama";
            return { destroy() {} };
          },
        };
        Object.defineProperty(navigator, "share", {
          value: undefined,
          configurable: true,
        });
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (text) => {
              window.__shared = text;
            },
          },
          configurable: true,
        });
      });
      const page = await ctx.newPage(),
        errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin + "/product/qa?variant=EUR%2020");
      await page.locator(".pd-loaded").waitFor();
      assert.match(
        await page.locator("[data-pd-price]").textContent(),
        /19,00/,
      );
      assert.match(
        await page.locator("[data-pd-benefit]").textContent(),
        /15 xüsusi/,
      );
      assert.equal(
        await page.locator("input[name=pd-variant]:checked").inputValue(),
        "1",
      );
      await page.locator("[data-pd-gallery-step='1']").click();
      assert.match(
        await page.locator("[data-pd-gallery-count]").textContent(),
        /^2/,
      );
      await page.locator(".pd-visual").evaluate((el) => {
        el.dispatchEvent(
          new TouchEvent("touchstart", {
            bubbles: true,
            changedTouches: [
              new Touch({
                identifier: 1,
                target: el,
                clientX: 250,
                clientY: 100,
              }),
            ],
          }),
        );
        el.dispatchEvent(
          new TouchEvent("touchend", {
            bubbles: true,
            changedTouches: [
              new Touch({
                identifier: 1,
                target: el,
                clientX: 100,
                clientY: 100,
              }),
            ],
          }),
        );
      });
      assert.match(
        await page.locator("[data-pd-gallery-count]").textContent(),
        /^1 \/ 2$/,
      );
      await page.waitForTimeout(320);
      await page.locator("[data-pd-zoom]").click();
      await page.locator(".pd-gallery-dialog").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("[data-pd-share]").click();
      assert.match(await page.evaluate(() => window.__shared), /variant=EUR/);
      await page.locator("[data-pd-favorite]").click();
      assert.equal(
        await page.locator("[data-pd-favorite]").getAttribute("aria-pressed"),
        "true",
      );
      await page.locator("[data-pd-tab=features]").click();
      assert.match(
        await page.locator("#pd-panel-features").textContent(),
        /Avropa/,
      );
      await page.locator("[data-pd-tab=faq]").click();
      await page.locator(".pd-accordion summary").click();
      assert.equal(
        await page.locator(".pd-accordion").evaluate((e) => e.open),
        true,
      );
      await page.locator("input[name=pd-variant]").nth(2).check();
      assert.equal(
        await page.locator(".pd-actions [data-pd-buy]").isDisabled(),
        true,
      );
      await page.locator("input[name=pd-variant]").nth(0).check();
      assert.match(
        await page.locator("[data-pd-price]").textContent(),
        /10,00/,
      );
      await page.locator("[data-pd-qty='1']").click();
      assert.match(
        await page.locator("[data-pd-total]").textContent(),
        /20,00/,
      );
      for (const width of [320, 390, 768, 769, 1024, 1139, 1140, 1920, 1440]) {
        await page.setViewportSize({ width, height: 960 });
        const fits = await page.locator("[data-pd-image]").evaluate(async img => {
          await img.decode();
          const box = img.getBoundingClientRect();
          const frame = img.closest(".pd-visual");
          const style = getComputedStyle(img);
          return img.naturalWidth === img.naturalHeight &&
            Math.abs(box.width - box.height) < 1 &&
            Math.abs(box.width - frame.clientWidth) < 1 &&
            Math.abs(box.height - frame.clientHeight) < 1 &&
            style.padding === "0px" && style.objectFit === "contain";
        });
        assert.ok(fits, "Square product image fills the gallery at " + width);
        for (const sel of [
          ".pd-page",
          ".pd-purchase-panel",
          ".pd-variant-list",
        ])
          assert.equal(
            await page
              .locator(sel)
              .evaluate((e) => e.scrollWidth > e.clientWidth + 1),
            false,
            sel + " " + width,
          );
        assert.equal(
          await page.locator(".pd-sticky").isVisible(),
          width <= 768,
        );
        assert.equal(
          await page
            .locator(".pd-purchase-panel")
            .evaluate((e) => getComputedStyle(e).position),
          width <= 768 ? "static" : "sticky",
        );
      }
      if (process.env.DIGIONE_QA_SCREENSHOTS) {
        await page.evaluate(() => scrollTo(0, 0));
        await page.screenshot({
          path: path.join(
            process.env.DIGIONE_QA_SCREENSHOTS,
            "product-desktop.png",
          ),
        });
      }
      await page.setViewportSize({ width: 390, height: 900 });
      if (process.env.DIGIONE_QA_SCREENSHOTS) {
        await page.evaluate(() => scrollTo(0, 0));
        await page.screenshot({
          path: path.join(
            process.env.DIGIONE_QA_SCREENSHOTS,
            "product-mobile.png",
          ),
        });
        await page.locator(".pd-purchase-panel").scrollIntoViewIfNeeded();
        await page.screenshot({
          path: path.join(
            process.env.DIGIONE_QA_SCREENSHOTS,
            "product-mobile-purchase.png",
          ),
        });
      }
      await page.locator(".pd-sticky [data-pd-add]").evaluate((b) => {
        b.click();
        b.click();
      });
      await page.locator("[data-pd-success]").waitFor();
      assert.equal(
        await page.evaluate(() => window.DigioneShop.getCart()["qa::USD%2010"]),
        2,
      );
      await page.locator("[data-pd-quantity]").fill("0");
      assert.equal(
        await page.locator(".pd-sticky [data-pd-buy]").isDisabled(),
        true,
      );
      await page.locator("[data-pd-quantity]").fill("1");
      await page.evaluate(() => {
        window.__failCart = true;
      });
      await page.locator(".pd-sticky [data-pd-add]").click();
      await page.locator("[data-pd-error]").waitFor();
      assert.match(
        await page.locator("[data-pd-error]").textContent(),
        /sinxronlaşma/,
      );
      await page.evaluate(() => {
        window.__failCart = false;
      });
      const form = page.locator("[data-pd-review]");
      await form.locator("[name=fullName]").fill("QA müştəri");
      await form
        .locator("textarea")
        .fill("Məhsul üçün kifayət qədər uzun sınaq rəyi");
      await form.locator("button").click();
      await page.waitForFunction(() =>
        window.__calls.some(
          (c) => c.endpoint === "customer/reviews" && c.body.productId === "qa",
        ),
      );
      await page.evaluate(
        () => (document.documentElement.dataset.theme = "light"),
      );
      assert.equal(
        await page
          .locator(".pd-page")
          .evaluate((e) => e.scrollWidth > e.clientWidth + 1),
        false,
      );
      await page.goto(origin + "/product/qa?variant=missing");
      await page.locator(".pd-loaded").waitFor();
      assert.equal(
        await page.locator(".pd-actions [data-pd-buy]").isDisabled(),
        true,
      );
      await page.goto(origin + "/product/fam1");
      await page.locator(".pd-loaded").waitFor();
      await page.locator('[data-pd-family][href="/product/fam2"]').click();
      await page.waitForURL("**/product/fam2");
      await page.locator(".pd-loaded").waitFor();
      assert.match(await page.locator("[data-pd-price]").textContent(), /8,00/);
      await page.locator(".pd-sticky [data-pd-add]").click();
      await page.locator("[data-pd-success]").waitFor();
      assert.equal(
        await page.evaluate(() => window.DigioneShop.getCart().fam2),
        1,
      );
      assert.equal(
        (await page
          .locator("[data-pd-group=recent] .dg-product-card")
          .count()) > 0,
        true,
      );
      await page.goto(origin + "/product/game");
      await page.locator(".pd-loaded").waitFor();
      assert.equal(
        await page.locator(".pd-sticky [data-pd-buy]").isDisabled(),
        true,
      );
      await page.evaluate(() => {
        window.__verified = true;
        document
          .querySelector("[data-pd-lookup]")
          .dispatchEvent(new Event("digione:player-state", { bubbles: true }));
      });
      await page.locator(".pd-sticky [data-pd-buy]").click();
      await page.waitForURL("**/checkout");
      await page.goto(origin + "/product/qa");
      await page.locator(".pd-loaded").waitFor();
      await page.evaluate(() => sessionStorage.setItem("guest", "1"));
      await page.locator(".pd-sticky [data-pd-buy]").click();
      await page.waitForURL("**/login?next=**");
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally {
      await browser.close();
    }
  },
);
