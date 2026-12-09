import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";

const context = { window: {} };
vm.runInNewContext(
  await fs.readFile(
    new URL("../../frontend/assets/js/search-index.js", import.meta.url),
    "utf8",
  ),
  context,
);
const { create, normalize } = context.window.DigioneSearchIndex;
const categories = [
  {
    id: "pubg",
    name: "PUBG Mobile",
    game: "pubg-mobile",
    active: true,
    order: 20,
  },
  { id: "uc", name: "ID YÜKLƏMƏ", parentId: "pubg", active: true, order: 10 },
  { id: "ai", name: "Süni intellekt", active: true },
  { id: "steam", name: "Steam", active: true },
];
const products = [
  {
    id: "uc-60",
    name: "60 UC",
    categoryId: "uc",
    price: 2,
    order: 20,
    active: true,
  },
  {
    id: "pubg-10",
    name: "PUBG Mobile 10 UC",
    categoryId: "uc",
    price: 1,
    order: 30,
    active: true,
    showOnHome: false,
  },
  {
    id: "ai-product",
    name: "İllik abunəlik",
    categoryId: "ai",
    price: 10,
    tags: ["ChatGPT"],
    active: true,
  },
  {
    id: "steam-20",
    name: "Steam 20 USD",
    categoryId: "steam",
    price: 30,
    popular: true,
    active: true,
  },
];
test("Partial search returns product and category results, including parent-category matches", () => {
  const index = create({ products, categories }),
    result = index.search("pub");
  assert.equal(result.categories[0].id, "pubg");
  assert.equal(
    result.categories.find((category) => category.id === "pubg").productCount,
    2,
  );
  assert.equal(
    result.categories.find((category) => category.id === "uc").label,
    "PUBG Mobile / ID YÜKLƏMƏ",
  );
  assert.equal(
    result.products.map((product) => product.id).join(","),
    "pubg-10,uc-60",
  );
  assert.equal(result.products[0].cents, 100);
  assert.equal(index.search("pub 60").products[0].id, "uc-60");
  const numericIndex = create({
    categories,
    products: [
      ...products,
      {
        id: "pubg-8100",
        name: "PUBG Mobile 8100 UC",
        categoryId: "uc",
        price: 100,
      },
    ],
  });
  assert.equal(
    numericIndex
      .search("pub 10")
      .products.map((product) => product.id)
      .join(","),
    "pubg-10",
  );
  assert.equal(index.search("pub 6000").products.length, 0);
  assert.equal(products[0].id, "uc-60");
});
test("Search handles Azerbaijani casing, accents, multiple words and tags", () => {
  const index = create({ products, categories });
  assert.equal(normalize("İLLİK ID YÜKLƏMƏ"), "illik id yukleme");
  assert.equal(index.search("suni intellekt").categories[0].id, "ai");
  assert.equal(index.search("illiK ABUNƏLİK").products[0].id, "ai-product");
  assert.equal(index.search("chatgpt").products[0].id, "ai-product");
  assert.equal(index.search("id yukleme").categories[0].id, "uc");
  assert.equal(index.search("  steam   20  ").products[0].id, "steam-20");
});
test("Inactive, orphaned and cyclic category trees cannot expose products in search", () => {
  const invalidCategories = [
    { id: "hidden", name: "PUBG hidden", active: false },
    { id: "hidden-child", name: "Hidden child", parentId: "hidden" },
    { id: "orphan", name: "PUBG orphan", parentId: "missing" },
    { id: "cycle-a", name: "PUBG cycle", parentId: "cycle-b" },
    { id: "cycle-b", name: "PUBG cycle", parentId: "cycle-a" },
  ];
  const invalidProducts = invalidCategories.map((category) => ({
    id: category.id,
    name: "PUBG private",
    categoryId: category.id,
    price: 1,
  }));
  const index = create({
    categories: [...categories, ...invalidCategories],
    products: [
      ...products,
      ...invalidProducts,
      {
        id: "inactive",
        name: "PUBG inactive",
        categoryId: "uc",
        price: 1,
        active: false,
      },
      { id: "invalid-price", name: "PUBG invalid", categoryId: "uc", price: 0 },
    ],
  });
  assert.equal(index.search("pub").products.length, 2);
  assert.equal(index.search("pub").categories.length, 2);
  assert.equal(index.search("missing-product").products.length, 0);
});
test("Empty search suggests root categories and popular products without mutating the catalogue", () => {
  const index = create({ products, categories }),
    result = index.search("");
  assert.ok(result.categories.every((category) => !category.parentId));
  assert.equal(result.products[0].id, "steam-20");
  assert.equal(index.search("<script>alert(1)</script>").products.length, 0);
  assert.equal(index.search("x".repeat(300)).query.length, 160);
});

test("Search corrects common misspellings and a single transposition without changing numeric packages", () => {
  const index = create({ products, categories });
  assert.deepEqual(
    index.search("pabg").products.map((p) => p.id),
    index.search("pubg").products.map((p) => p.id),
  );
  assert.deepEqual(
    index.search("stema").products.map((p) => p.id),
    index.search("steam").products.map((p) => p.id),
  );
  assert.equal(index.search("stean").products[0].id, "steam-20");
  assert.equal(index.search("PUBG 600").products.length, 0);
});
