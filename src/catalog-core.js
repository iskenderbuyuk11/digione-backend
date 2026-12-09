import { fail } from "./db.js";

// A cart key preserves the original product ID; the SKU is an optional suffix.
export function cartIdentity(value) {
  if (typeof value !== "string" || value.length > 500)
    fail(422, "Məhsul seçimi etibarlı deyil.");
  const [id, encoded, extra] = value.split("::");
  if (!id || extra !== undefined) fail(422, "Məhsul seçimi etibarlı deyil.");
  let sku = "";
  try {
    sku = encoded === undefined ? "" : decodeURIComponent(encoded);
  } catch {
    fail(422, "Variant etibarlı deyil.");
  }
  if (sku.length > 100 || (encoded !== undefined && !sku))
    fail(422, "Variant etibarlı deyil.");
  return { id, sku, key: id + (sku ? "::" + encodeURIComponent(sku) : "") };
}
export function selectVariant(product, sku = "") {
  if (!sku) {
    if (product.variants?.length) fail(422, "Məhsul variantını seçin.");
    return { ...product, variantSku: "", variantName: "" };
  }
  const variant = (product.variants || []).find(
    (v) => v.sku === sku && v.active !== false,
  );
  if (!variant) fail(422, "Seçilmiş variant artıq mövcud deyil.");
  return {
    ...product,
    ...variant,
    name: product.name,
    variantName: variant.name,
    variantSku: variant.sku,
    oldPrice: variant.oldPrice ?? variant.price,
    image: variant.image || product.image,
    costPrice: variant.costPrice ?? product.costPrice,
    bonus: variant.bonus ?? product.bonus,
  };
}
export const slugify = (value) =>
  String(value || "")
    .toLocaleLowerCase("az")
    .replace(/ə/g, "e")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 100);
export const productSlug = (product) =>
  product.slug || `${slugify(product.name) || "mehsul"}-${product.id}`;
export const productUrl = (product) =>
  "/product/" +
  encodeURIComponent(product.familySlug || productSlug(product)) +
  (product.familySlug ? "?variant=" + encodeURIComponent(product.id) : "");

export function productFamily(product) {
  if (product.variants?.length) return {};
  if (product.familySlug)
    return {
      familySlug: product.familySlug,
      familyName: product.familyName || product.name,
      variantLabel: product.variantLabel || product.name,
    };
  const name = String(product.name || "");
  const uc = name.match(/^PUBG Mobile (10|60|325|660|1800|3850|8100) UC$/i);
  if (uc)
    return {
      familySlug: "pubg-mobile-uc",
      familyName: "PUBG Mobile UC",
      variantLabel: uc[1] + " UC",
    };
  const steam = name.match(
    /^Steam (\d+(?:[.,]\d+)?) (USD|EUR|GBP|TRY)(?: Gift Card)?$/i,
  );
  if (steam)
    return {
      familySlug: "steam-wallet",
      familyName: "Steam Wallet",
      variantLabel: steam[1] + " " + steam[2].toUpperCase(),
      currency: product.currency || steam[2].toUpperCase(),
    };
  const ps = name.match(
    /^PlayStation (\d+(?:[.,]\d+)?) (USD|EUR|GBP|TRY)(?: Gift Card)?$/i,
  );
  if (ps)
    return {
      familySlug: "playstation-gift-card",
      familyName: "PlayStation Gift Card",
      variantLabel: ps[1] + " " + ps[2].toUpperCase(),
      currency: product.currency || ps[2].toUpperCase(),
    };
  return {};
}
