import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import postcss from "postcss";
const read = (path) =>
  fs.readFile(new URL("../../frontend/" + path, import.meta.url), "utf8");
const dashboard = postcss.parse(
  await read("assets/css/profile-sections.css"),
);
const cart = postcss.parse(await read("assets/css/cart.css"));
function property(css, width, selector, key) {
  let value;
  css.walkRules((rule) => {
    // Profile layout is scoped to .cd-hub and shares its base rule with passes.
    if (!rule.selectors.includes(selector) &&
        !(selector === ".cx-grid" && (rule.selectors.includes(".cd-hub .cx-grid") ||
          rule.selectors.includes(".cd-hub :is(.cx-grid, .cd-passes)")))) return;
    for (let p = rule.parent; p && p.type !== "root"; p = p.parent) {
      if (p.type !== "atrule" || !["media","container"].includes(p.name)) return;
      for (const [, kind, size] of p.params.matchAll(
        /(min|max)-width:\s*(\d+)px/g,
      ))
        if (kind === "max" ? width > Number(size) : width < Number(size))
          return;
    }
    rule.walkDecls(key, (d) => (value = d.value));
  });
  return value;
}
test("family and gift grid collapses safely on narrow mobile but stays two columns on desktop", () => {
  for (const width of [320, 390, 600])
    assert.match(
      property(dashboard, width, ".cx-grid", "grid-template-columns"),
      /^minmax\(0,\s*1fr\)$/,
    );
  for (const width of [1024, 1440])
    assert.match(
      property(dashboard, width, ".cx-grid", "grid-template-columns"),
      /repeat\(2,/,
    );
  assert.equal(property(cart, 320, ".ct-upsell article", "min-width"), "0");
  assert.match(
    property(cart, 390, ".ct-upsell-grid", "grid-template-columns"),
    /auto-fit/,
  );
});
test("invite and gift secrets are captured from fragments, not URL query, before login", async () => {
  const code = await read("assets/js/customer-extensions.js");
  for (const type of ["family", "gift"]) {
    const token = "a".repeat(64),
      store = new Map(),
      replaced = [];
    const context = {
      window: { DigioneApi: {} },
      location: {
        hash: "#" + type + "=" + token,
        pathname: "/profile",
        search: "?tab=" + type,
      },
      sessionStorage: {
        setItem: (k, v) => store.set(k, v),
        getItem: (k) => store.get(k),
      },
      history: { replaceState: (...args) => replaced.push(args) },
      Date,
      Object,
    };
    vm.runInNewContext(code, context);
    assert.equal(replaced[0][2], "/profile?tab=" + type);
    assert.equal(JSON.parse(store.get("dg-extension-invite")).token, token);
  }
});
test("mobile and desktop profile paths retain existing tabs and new family/gift navigation", async () => {
  const source = await read("assets/js/customer-auth.js"),
    profile = await read("assets/js/customer-dashboard.js"),
    html = await read("pages/customer.html");
  for (const tab of [
    "family",
    "gifts",
    "subscriptions",
    "game-accounts",
    "loyalty",
  ]) {
    assert.ok(source.includes("/profile?tab=" + tab));
    assert.ok(profile.includes('"' + tab + '"'));
  }
  assert.ok(
    html.indexOf("customer-extensions.js") <
      html.indexOf("customer-dashboard.js"),
  );
});
