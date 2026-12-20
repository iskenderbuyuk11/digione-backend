import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";

const root = new URL("../../frontend/assets/js/", import.meta.url);
const authSource = await fs.readFile(new URL("customer-auth.js", root), "utf8");
const legalSource = await fs.readFile(new URL("legal-client.js", root), "utf8");

test("mobile and desktop profile actions are navigation, never a legal page footer", () => {
  const window = { DigioneApi: {}, addEventListener() {} };
  vm.runInNewContext(authSource, {
    window,
    location: { search: "", pathname: "/profile" },
    URL, URLSearchParams,
    matchMedia: () => ({ matches: false }),
    document: { querySelector: () => null, addEventListener() {} },
  });
  const user = { id: "qa-id", name: "DigiOne Test", email: "qa@example.test" };
  for (const dropdown of [true, false]) {
    const html = window.DigioneAuth.profilePanelMarkup(user, { walletBalanceCents: 1250 }, { dropdown });
    assert.doesNotMatch(html, /<footer\b/i);
    assert.match(html, /<nav class="dg-pp-footer" aria-label="Hesab əməliyyatları">/);
    assert.match(html, /href="\/profile\?tab=subscriptions"/);
    assert.match(html, /href="\/support"/);
    assert.match(html, dropdown ? /data-user-logout/ : /data-cd-logout/);
    assert.ok(html.includes("12,50 ₼"));
  }
});

// Minimal DOM double: it preserves document order and CSS selector semantics
// for page footers and legacy nested profile footers. The real legal init and
// mutation callback run unchanged.
async function legalHarness({ pageFooter = true, plainPageFooter = false } = {}) {
  const node = (tag, classes = [], topLevel = false, data = {}) => ({
    tag, classes: new Set(classes), topLevel, dataset: data, children: [],
    append(child) { this.children.push(child); },
    classList: { add() {} },
    querySelector(selector) {
      if (selector === "[data-legal-footer]")
        return this.children.find((n) => Object.hasOwn(n.dataset, "legalFooter"))
          || this.children.map(n => n.querySelector(selector)).find(Boolean) || null;
      if (selector === ".dc-footer-grid") return this.children.find((n) => n.classes.has("dc-footer-grid")) || null;
      return null;
    },
  });
  const profile = node("footer", ["dg-pp-footer"]);
  const site = node("footer", plainPageFooter ? [] : ["dg-site-footer"], true, plainPageFooter ? {} : { siteFooter: "" });
  if (pageFooter && !plainPageFooter) site.append(node("div", ["dc-footer-grid"]));
  const nodes = pageFooter ? [profile, site] : [profile];
  const matches = (n, selector) => {
    selector = selector.trim();
    if (selector === "[data-site-footer]") return Object.hasOwn(n.dataset, "siteFooter");
    if (selector === "body > footer") return n.topLevel && n.tag === "footer";
    if (selector === "footer") return n.tag === "footer";
    const parts = selector.match(/^(footer)?\.([a-z-]+)$/);
    return !!parts && (!parts[1] || n.tag === parts[1]) && n.classes.has(parts[2]);
  };
  let init, mutation;
  const context = {
    window: { dispatchEvent() {} },
    document: {
      readyState: "loading", body: {},
      addEventListener(name, cb) { if (name === "DOMContentLoaded") init = cb; },
      querySelectorAll: () => [],
      querySelector: (selectors) => nodes.find(n => selectors.split(",").some(s => matches(n, s))) || null,
      createElement: tag => node(tag),
    },
    fetch: async url => ({
      ok: true,
      json: async () => url.endsWith("/cookies")
        ? { choices: { necessary: true } }
        : { documentSlugs: ["privacy"], company: { status: "Satıcı", legalName: "TEST", taxId: "TEST", address: "TEST" } },
    }),
    localStorage: { removeItem() {} },
    CustomEvent: class {},
    MutationObserver: class { constructor(cb) { mutation = cb; } observe() {} },
    requestAnimationFrame: cb => cb(),
  };
  vm.runInNewContext(legalSource, context);
  await init();
  return { profile, site, mutation: () => mutation() };
}

test("legal details are appended to the real storefront footer, not the earlier profile footer", async () => {
  const { profile, site, mutation } = await legalHarness();
  assert.equal(profile.children.length, 0);
  const grid = site.querySelector(".dc-footer-grid");
  const block = grid.querySelector("[data-legal-footer]");
  assert.ok(block);
  assert.match(block.innerHTML, /Məxfilik siyasəti/);
  mutation();
  mutation();
  assert.equal(grid.children.length, 1);
  assert.equal(profile.children.length, 0);
});

test("standalone legal page retains its direct body footer", async () => {
  const { profile, site } = await legalHarness({ plainPageFooter: true });
  assert.equal(profile.children.length, 0);
  assert.ok(site.querySelector("[data-legal-footer]"));
});

test("no page footer means no legal content injected into account or dialog footers", async () => {
  const { profile, mutation } = await legalHarness({ pageFooter: false });
  mutation();
  assert.equal(profile.children.length, 0);
});
