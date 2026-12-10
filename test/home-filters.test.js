import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const source = fs.readFileSync(
  new URL("../../frontend/assets/js/catalog.js", import.meta.url),
  "utf8",
);
const engine = source.slice(
  source.indexOf("  function applyFilters("),
  source.indexOf("  function syncControls()"),
);
const base = {
  type: "all",
  category: "",
  min: "",
  max: "",
  sort: "featured",
  query: "",
  region: "",
  stock: "all",
  discount: false,
};
const products = [
  {
    id: "one",
    name: "Steam 10",
    categoryId: "child",
    categoryPath: ["root", "child"],
    cents: 1000,
    discount: 10,
    inStock: true,
    popular: true,
    salesCount: 9,
    order: 2,
    region: "US",
    addedAt: new Date().toISOString(),
  },
  {
    id: "two",
    name: "Steam 20",
    categoryId: "child",
    categoryPath: ["root", "child"],
    cents: 2000,
    discount: 30,
    inStock: false,
    popular: false,
    salesCount: 3,
    order: 1,
    region: "EU",
    addedAt: "2020-01-01",
  },
  {
    id: "three",
    name: "PUBG",
    categoryId: "other",
    cents: 500,
    discount: 0,
    inStock: true,
    salesCount: 1,
    order: 3,
    variants: [{ region: "EU" }],
    addedAt: "2021-01-01",
  },
];
const context = vm.createContext({
  products,
  shop: { products },
  categories: [],
  filters: base,
  region: "",
  inStockOnly: false,
  stockState: "all",
  discountOnly: false,
  allIds: null,
  searchIndex: null,
  normalize: (s) => String(s).toLowerCase(),
  readPrice: (s) =>
    s === "" ? null : Math.round(Number(s.replace(",", ".")) * 100),
});
vm.runInContext(engine + "\nglobalThis.match=applyFilters;", context);
const match = (f) => Array.from(context.match({ ...base, ...f }), (p) => p.id);
test("Home filters combine parent category, decimal prices, availability and discounts", () => {
  assert.deepEqual(
    match({
      category: "root",
      min: "9,50",
      max: "15",
      stock: "in",
      discount: true,
    }),
    ["one"],
  );
  assert.deepEqual(match({ stock: "out" }), ["two"]);
  assert.deepEqual(match({ region: "EU", stock: "in" }), ["three"]);
});
test("Home sorting uses real popularity, discounts, prices, dates and sales", () => {
  assert.deepEqual(match({ sort: "discount" }), ["two", "one", "three"]);
  assert.deepEqual(match({ sort: "price-asc" }), ["three", "one", "two"]);
  assert.deepEqual(match({ sort: "price-desc" }), ["two", "one", "three"]);
  assert.deepEqual(match({ sort: "popular" }), ["one", "two", "three"]);
  assert.equal(match({ sort: "newest" })[0], "one");
});
test("Legacy filters and empty results are preserved", () => {
  assert.deepEqual(match({ type: "popular" }), ["one"]);
  assert.deepEqual(match({ type: "new" }), ["one"]);
  assert.deepEqual(match({ type: "discount" }), ["two", "one"]);
  assert.deepEqual(match({ min: "999" }), []);
  assert.deepEqual(match({ query: "Steam 10" }), ["one"]);
});
test("Draft counts never mutate the applied filter state or product order", () => {
  const original = JSON.stringify(base),
    order = products.map((p) => p.id);
  match({ category: "root", sort: "discount", min: "10" });
  assert.equal(JSON.stringify(base), original);
  assert.deepEqual(
    products.map((p) => p.id),
    order,
  );
  assert.deepEqual(match({}), ["two", "one", "three"]);
});
