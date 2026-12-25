import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const root = fileURLToPath(new URL("../../frontend/", import.meta.url));
const { DIGIONE_PLAYWRIGHT_PATH: pw, DIGIONE_CHROME_PATH: chrome } =
  process.env;
test(
  "Mobile search fills the visible screen and scrolls above the keyboard",
  { skip: !pw || !chrome },
  async () => {
    const { chromium } = createRequire(import.meta.url)(pw);
    const browser = await chromium.launch({
      executablePath: chrome,
      headless: true,
    });
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      });
      page.setDefaultTimeout(2500);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const html = (
        await fs.readFile(path.join(root, "index.html"), "utf8")
      ).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (s) =>
        /\/((category-ui|mobile-navigation|search-index|search)\.js)\?/.test(s)
          ? s
          : "",
      );
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== "https://shop.test") return route.abort();
        if (url.pathname === "/")
          return route.fulfill({ contentType: "text/html", body: html });
        const file = path.resolve(root, "." + url.pathname);
        if (!file.startsWith(root)) return route.abort();
        await route.fulfill({ path: file }).catch(() => route.abort());
      });
      await page.addInitScript(() => {
        window.DigioneCategories = [
          { id: "games", name: "Oyunlar", active: true },
        ];
        window.DigioneShop = {
          products: Array.from({ length: 12 }, (_, i) => ({
            id: "p" + i,
            name: "Steam Wallet " + (i + 1),
            image: "steam",
            categoryId: "games",
            active: true,
            cents: 100,
          })),
          getCart: () => ({}),
          formatPrice: () => "1,00 ₼",
          openProduct: (id) => (window.selected = id),
        };
      });
      await page.goto("https://shop.test/");
      const open = page.locator("[data-mobile-search]");
      await open.tap();
      const q = page.locator("#sr-query");
      assert.equal(
        await q.evaluate((el) => el === document.activeElement),
        true,
      );
      await q.fill("Steam");
      await page.locator(".sr-all").waitFor();
      for (const [height, top] of [
        [844, 0],
        [355, 60],
        [205, 0],
        [380, 0],
      ]) {
        const fits = await page.evaluate(
          ([height, top]) => {
            const view = window.visualViewport;
            Object.defineProperties(view, {
              height: { value: height, configurable: true },
              offsetTop: { value: top, configurable: true },
            });
            view.dispatchEvent(new Event("resize"));
            view.dispatchEvent(new Event("scroll"));
            const d = document.querySelector(".sr-dialog"),
              box = d.getBoundingClientRect();
            const results = d.querySelector(".sr-results");
            results.scrollTop = 10000;
            const last = results
              .querySelector(".sr-product:last-child")
              .getBoundingClientRect();
            return [
              box.width,
              box.top,
              box.height,
              results.clientHeight > 60,
              last.bottom <= top + height,
              d.matches(":modal"),
              d.querySelector(".sr-close").getBoundingClientRect().top >= top,
              d.scrollWidth <= d.clientWidth,
            ];
          },
          [height, top],
        );
        if (height === 380 && process.env.DIGIONE_QA_SCREENSHOTS)
          await page
            .locator(".sr-dialog")
            .screenshot({
              path: path.join(process.env.DIGIONE_QA_SCREENSHOTS, "search.png"),
            });
        assert.deepEqual(fits, [
          390,
          top,
          height,
          true,
          true,
          true,
          true,
          true,
        ]);
      }
      await page.locator(".sr-close").tap();
      assert.equal(await page.locator(".sr-dialog[open]").count(), 0);
      await open.tap();
      await page.locator(".sr-product").first().tap();
      assert.ok(await page.evaluate(() => window.selected));
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  },
);
