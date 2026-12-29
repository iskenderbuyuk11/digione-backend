const ucPattern = /(?:^|[^\p{L}\d])(\d+)\s*uc(?![\p{L}\d])/iu;
const amount = (text) => String(text).match(ucPattern)?.[1];
const variantUrl = (url, sku) => url + "?variant=" + encodeURIComponent(sku);

export function supportProducts(data, query, normalize) {
  const categories = new Map(data.categories.map((c) => [c.id, c.name]));
  const wanted = amount(query);
  const words = [...new Set(query.split(/[^\p{L}\d]+/u).filter((w) => w.length > 2))];
  const scored = data.products.map((p) => {
    const category = categories.get(p.categoryId);
    const variants = p.variants || [];
    const names = normalize([p.name, category, ...variants.map((v) => v.name)].join(" "));
    const exact = wanted && (amount(p.name) === wanted || variants.some((v) => amount(v.name) === wanted));
    const score = (exact ? 100 : 0) + words.filter((w) => names.includes(w)).length;
    return { p, category, score };
  }).sort((a, b) => b.score - a.score);
  return scored.filter((item) => !scored[0]?.score || item.score > 0)
    .slice(0, scored[0]?.score ? 16 : 8)
    .map(({ p, category }) => ({
      id: p.id, name: p.name, priceAZN: p.price, category,
      delivery: p.delivery, game: p.game, requiresPlayerId: p.requiresPlayerId,
      loginTopup: p.loginTopup === true, region: p.region, bonus: p.bonus,
      description: String(p.description || "").replace(/<[^>]*>/g, " ").slice(0, 480),
      inStock: p.inStock === true, isSample: p.isSample === true, url: p.url,
      variants: (p.variants || []).map((v) => ({
        name: v.name, priceAZN: v.price, inStock: v.inStock,
        region: v.region, currency: v.currency, bonus: v.bonus, url: variantUrl(p.url, v.sku),
      })),
    }));
}

// A short display request can have a single exact catalogue match even if
// the model omits the link or only supplies the parent product URL.
export function includeRequestedProduct(text, query, products, normalize) {
  const wanted = amount(query);
  if (!wanted && !normalize) return text;
  if (/sifaris|odenis|geri qaytar|gelmedi|catmadi|refund|order|payment/.test(query)) return text;
  const matches = products.filter(p => !p.isSample && p.url).flatMap(p => {
    if (wanted) {
      if (p.variants.length)
        return p.variants.filter(v => amount(v.name) === wanted).map(v => ({ p, url: v.url }));
      return amount(p.name) === wanted ? [{ p, url: p.url }] : [];
    }
    const name = normalize(p.name);
    return name.length >= 3 && query.includes(name) ? [{ p, url: p.url }] : [];
  });
  if (matches.length !== 1) return text;
  const { p, url } = matches[0];
  if (text.includes(url)) return text;
  if (url !== p.url && text.includes(p.url) && !text.includes(p.url + "?"))
    return text.replace(p.url, url);
  if (/\/(?:category|product)\//i.test(text)) return text;
  return text.slice(0, Math.max(0, 5999 - url.length)) + "\n" + url;
}

// Only public catalogue records can supply a card's price, artwork and destination.
export function attachProducts(messages, products) {
  const index = new Map();
  for (const p of products) {
    index.set(p.url, p);
    index.set("/product/" + p.slug, p);
    index.set("/product/" + p.id, p);
  }
  for (const message of messages) {
    if (message.sender !== "ai") continue;
    const cards = new Map();
    const description = String(message.body || "").replace(
      /(?<![\w/@.:])(?:!?\[[^\]\n]{0,180}\]\()?[<`]?((?:(?:https?:\/\/)?(?:www\.)?digione\.az)?\/(?:category|product)\/[^\s<>()\[\]*"'`]+)[>`]?\)?/gi,
      (original, raw) => {
        const path = raw.replace(/^(?:www\.)?digione\.az\//i, "/").replace(/[.,;:!?]+$/, "");
        const link = new URL(path, "https://digione.az");
        const p = index.get(link.pathname.replace(/\/$/, ""));
        if (!p) return original;
        const sku = link.searchParams.get("variant");
        const v = sku && p.variants?.find((item) => item.sku === sku);
        if (sku && !v) return original;
        const item = v || p;
        const url = v ? variantUrl(p.url, v.sku) : p.url;
        if (cards.size >= 6 && !cards.has(url)) return original;
        cards.set(url, {
          url, name: p.name, variant: v?.name || "", image: item.image || p.image,
          price: item.price, oldPrice: item.oldPrice, inStock: item.inStock,
          from: !v && p.variants?.length > 1,
        });
        return "";
      },
    );
    if (cards.size) {
      message.products = [...cards.values()];
      message.displayBody = description
        .replace(/^\s*(?:[-*•]|\d+[.)]|(?:məhsul\s+)?(?:link|keçid|url)\s*:)\s*$/gim, "")
        .replace(/\n{3,}/g, "\n\n").trim();
    }
  }
}
