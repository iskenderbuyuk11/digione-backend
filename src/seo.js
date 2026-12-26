import { config } from "./config.js";
import { slugify } from "./catalog-core.js";

export const escapeHtml = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const clean = (v) =>
  String(v || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
export const categorySlug = (c) => {
  return c.slug || slugify(c.name) || 'kateqoriya';
};
const absolute = (v) => {
  try {
    const u = new URL(v, config.origin);
    return ["http:", "https:"].includes(u.protocol) ? u.href : "";
  } catch {
    return "";
  }
};
const imageUrl = (p) =>
  /^[a-z0-9-]+$/.test(p.image || "")
    ? absolute(`/assets/images/products/${p.image}-800.webp`)
    : absolute(p.image);
const privatePath =
  /^\/(?:api|admin|support-admin|streamer|widget|dashboard|widgets|my-widgets|contracts|guide|notifications|settings|profile|profil|balance|bonuses|favorites|cart|checkout|support|login|register|forgot-password|reset-password|verify-email|resend-verification|maintenance)(?:\/|$)/;
const pages = {
  "/rewards": ["Mükafatlar", "Digione mükafatları, bonus balansı və şəxsi iştirak tarixçəsi."],
  "/rewards/wheel": ["Şans çarxı", "Şans çarxının statusu, iştirak şərtləri və mükafat qaydaları."],
  "/": [
    "Rəqəmsal məhsullar",
    "Oyun kartları və rəqəmsal məhsullar. Qiymət, region və çatdırılma şərtlərini müqayisə et.",
  ],
  "/endirimler": [
    "Endirimli məhsullar",
    "Aktiv rəqəmsal məhsul endirimləri, qiymətlər və istifadə şərtləri.",
  ],
  "/populyar": [
    "Seçilmiş məhsullar",
    "Rəqəmsal kataloqda seçilmiş məhsullar və mövcud variantlar.",
  ],
  "/kateqoriya": [
    "Məhsul kateqoriyaları",
    "Məhsulları kateqoriya, qiymət, region və stoka görə seç.",
  ],
  "/xeberler": [
    "Xəbərlər",
    "Digione-dən dərc edilmiş xəbərlər və rəqəmsal məhsul bələdçiləri.",
  ],
  "/haqqimizda": [
    "Haqqımızda — Digione.az",
    "Digione-un tarixçəsi, təsisçisi Isgender Pashayev, rəqəmsal məhsullarımız, sifariş prosesi və əlaqə məlumatları.",
  ],
  "/melumat": [
    "Məlumat mərkəzi",
    "Digione haqqında məlumat, əlaqə və alış-veriş qaydaları.",
  ],
  "/melumat/topic=terms": [
    "İstifadə şərtləri",
    "DIGIONE hesabından istifadə, rəqəmsal məhsul sifarişləri, ödəniş və alıcının hüquqları.",
  ],
  "/melumat/topic=privacy": [
    "Məxfilik siyasəti",
    "DIGIONE-də fərdi məlumatların hansı məqsədlərlə işlənildiyi və hüquqlarınızı necə həyata keçirə biləcəyiniz.",
  ],
  "/legal": [
    "Hüquqi sənədlər",
    "Qüvvədə olan müqavilələr, məxfilik və geri ödəniş qaydaları.",
  ],
};
export function seoContext(url, data, explicitProduct) {
  const u = new URL(url, config.origin),
    path = u.pathname.replace(/\.html$/, "").replace(/\/$/, "") || "/";
  const product =
    explicitProduct ||
    (path.startsWith("/product/")||path.startsWith('/category/')
      ? data.products.find(
          (p) => p.url?.split('?')[0]===path || (path.startsWith('/product/')&&(p.slug === path.slice(9) || p.id === path.slice(9))),
        )
      : null);
  const category = path.startsWith("/category/")
    ? data.categories.find((c) => (c.url || '/category/'+categorySlug(c)) === path)
    : path === "/kateqoriya"
      ? data.categories.find((c) => c.id === u.searchParams.get("category"))
      : null;
  return { u, path, product, category };
}
export function renderSeo(
  html,
  url,
  data,
  {
    product: explicitProduct,
    nonce = "",
    privatePage = false,
    status = 200,
  } = {},
) {
  if (!/<base\b/i.test(html))
    html = html.replace(/<head>/i, '<head><base href="/">');
  const { u, path, product, category } = seoContext(url, data, explicitProduct);
  const settings = data.site.settings || {},
    brand = clean(settings.name || "Digione"),
    origin = new URL(config.origin).origin;
  let canonical = absolute(path),
    title,
    description;
  const indexable =
    !privatePage &&
    !privatePath.test(path) &&
    !product?.isSample &&
    !u.searchParams.has("q");
  const schema = [];
  const organization = {
    "@type": "Organization",
    "@id": origin + "/#organization",
    name: brand,
    url: origin + "/",
    logo: absolute(settings.logo || "/assets/brands/digione-social.webp?v=gold-1"),
  };
  if (indexable)
    schema.push(organization, {
      "@type": "WebSite",
      "@id": origin + "/#website",
      url: origin + "/",
      name: brand,
      inLanguage: "az",
      publisher: { "@id": organization["@id"] },
    });
  let image = absolute(
    settings.seoImage || (new Date().getUTCMonth() === 11
      ? "/assets/brands/digione-holiday.webp?v=gold-1"
      : "/assets/brands/digione-social.webp?v=gold-1"),
  );
  const breadcrumb = [
    {
      "@type": "ListItem",
      position: 1,
      name: "Ana səhifə",
      item: origin + "/",
    },
  ];
  if (status >= 400) {
    title = status === 503 ? "Texniki xidmət" : "Səhifə tapılmadı";
    description =
      status === 503
        ? "Saytda texniki xidmət aparılır. Bir az sonra yenidən yoxla."
        : "Axtarılan səhifə mövcud deyil. Ana səhifədən məhsullara bax.";
  } else if (product) {
    title = clean(product.seoTitle || product.familyName || product.name);
    description = clean(
      product.seoDescription ||
        product.description ||
        `${product.name}: qiymət, variantlar, region və çatdırılma şərtləri.`,
    );
    canonical = absolute(new URL(product.url, origin).pathname);
    image = imageUrl(product) || image;
    for (const id of [...(product.categoryPath || [])].reverse()) {
      const c = data.categories.find((c) => c.id === id);
      if (c)
        breadcrumb.push({
          "@type": "ListItem",
          position: breadcrumb.length + 1,
          name: c.name,
          item: absolute(c.url || "/category/" + categorySlug(c)),
        });
    }
    breadcrumb.push({
      "@type": "ListItem",
      position: breadcrumb.length + 1,
      name: title,
      item: canonical,
    });
    if (indexable) {
      const reviews = data.community.reviews.filter(
        (r) =>
          r.productId === product.id &&
          r.purchaseVerification?.verified &&
          Number.isInteger(r.rating) &&
          r.rating >= 1 &&
          r.rating <= 5,
      );
      const item = {
        "@type": "Product",
        "@id": canonical + "#product",
        name: title,
        description,
        image: [image],
        sku: product.id,
        url: canonical,
        brand: { "@type": "Brand", name: brand },
        offers: {
          "@type": "Offer",
          price: Number(product.price).toFixed(2),
          priceCurrency: "AZN",
          url: canonical,
          availability:
            "https://schema.org/" +
            (product.inStock ? "InStock" : "OutOfStock"),
          seller: { "@id": organization["@id"] },
        },
      };
      if (reviews.length)
        item.aggregateRating = {
          "@type": "AggregateRating",
          ratingValue:
            reviews.reduce((s, r) => s + r.rating, 0) / reviews.length,
          reviewCount: reviews.length,
          bestRating: 5,
          worstRating: 1,
        };
      schema.push(item);
    }
    const content = `<section class="pd-page" data-server-product><div class="pd-layout"><img class="pd-art" src="${escapeHtml(image)}" alt="${escapeHtml(product.name)}" width="800" height="700" fetchpriority="high"><div class="pd-info"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(description)}</p><p class="pd-price">${Number(product.price).toFixed(2)} ₼</p><p>${product.inStock ? "Stokda var" : "Stokda yoxdur"}</p></div></div></section>`;
    html = html.replace(/(<main\b[^>]*>)/, "$1" + content);
  } else if (category) {
    title = clean(category.seoTitle || category.name);
    description = clean(
      category.seoDescription ||
        category.description ||
        `${category.name}: mövcud məhsullar, regionlar və qiymətlər.`,
    );
    canonical = absolute(category.url || "/category/" + categorySlug(category));
    image = absolute(category.image) || image;
    const items = data.products.filter((p) =>
      (p.categoryPath || [p.categoryId]).includes(category.id),
    );
    for(const parentId of [...(category.categoryPath||[])].reverse().filter(id=>id!==category.id)){
      const parent=data.categories.find(c=>c.id===parentId);
      if(parent)breadcrumb.push({'@type':'ListItem',position:breadcrumb.length+1,name:parent.name,item:absolute(parent.url)});
    }
    breadcrumb.push({
      "@type": "ListItem",
      position: breadcrumb.length+1,
      name: title,
      item: canonical,
    });
    if (indexable)
      schema.push({
        "@type": "CollectionPage",
        name: title,
        url: canonical,
        description,
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: items.length,
          itemListElement: items
            .slice(0, 100)
            .map((p, i) => ({
              "@type": "ListItem",
              position: i + 1,
              url: absolute(p.url),
              name: p.name,
            })),
        },
      });
    html = html.replace(
      "<body",
      `<body data-category-id="${escapeHtml(category.id)}"`,
    );
    html = html.replace(
      /(<main\b[^>]*>)/,
      `$1<section class="dg-category-hero" data-server-category><h1>${escapeHtml(title)}</h1><p>${escapeHtml(description)}</p><p>${items.length} məhsul</p>${items
        .slice(0, 60)
        .map(
          (p) =>
            `<a href="${escapeHtml(p.url)}">${escapeHtml(p.name)} · ${Number(p.price).toFixed(2)} ₼</a>`,
        )
        .join(" · ")}</section>`,
    );
  } else {
    const page =
      pages[path] ||
      (path.startsWith("/legal/")
        ? [
            path.slice(7).replaceAll("-", " "),
            "Digione hüquqi sənədi və qüvvədə olan istifadə şərtləri.",
          ]
        : [
            "Şəxsi kabinet",
            "Hesabına təhlükəsiz giriş et və sifarişlərini idarə et.",
          ]);
    [title, description] = page;
    if (path === "/") {
      title = clean(settings.seoTitle || title);
      description = clean(
        settings.seoDescription || settings.description || description,
      );
    }
    if (path === "/melumat" && u.searchParams.has("topic")) {
      const p = data.community.pages[u.searchParams.get("topic")];
      if (p) {
        title = clean(p.title);
        description = clean(
          (p.paragraphs || []).join(" ") || p.content || description,
        );
        canonical +=
          "?topic=" + encodeURIComponent(u.searchParams.get("topic"));
      }
    }
    if (path === "/xeberler" && u.searchParams.has("id")) {
      const p = data.community.news.find(
        (n) => n.id === u.searchParams.get("id"),
      );
      if (p) {
        title = clean(p.seoTitle || p.title);
        description = clean(p.seoDescription || p.excerpt);
        image = absolute(p.image) || image;
        canonical += "?id=" + encodeURIComponent(p.id);
      }
    }
  }
  if (indexable && breadcrumb.length > 1)
    schema.push({ "@type": "BreadcrumbList", itemListElement: breadcrumb });
  if (path === "/") {
    const selection = data.site.home?.find((b) => b.kind === "all"),
      ids = selection?.productIds?.length
        ? new Set(selection.productIds)
        : null;
    const items = data.products
      .filter((p) => p.showOnHome !== false && (!ids || ids.has(p.id)))
      .slice(0, Math.min(60, Math.max(1, Number(selection?.count) || 12)));
    const cards = items
      .map((p) => {
        const href = escapeHtml(p.url);
        const name = escapeHtml(p.name);
        const artwork = p.image && imageUrl(p);
        const inStock = p.inStock !== false;
        const price = Number(p.price).toFixed(2).replace(".", ",");
        const oldPrice = Number(p.oldPrice);
        const discount = oldPrice > Number(p.price)
          ? Math.round((oldPrice - Number(p.price)) * 100 / oldPrice) : 0;
        return `<article class="dg-product-card">
          <div class="dg-product-card__media">
            <a class="dg-product-card__art" href="${href}" aria-label="${name}">
              ${artwork
                ? `<img src="${escapeHtml(artwork)}" alt="${name}" width="800" height="500" loading="lazy" decoding="async">`
                : '<svg class="dg-icon" aria-hidden="true"><use href="/assets/icons/lucide.svg#package-check"></use></svg>'}
            </a>
            <span class="dg-product-card__stock" data-available="${inStock}">${inStock ? "Stokda var" : "Stokda yoxdur"}</span>
          </div>
          <div class="dg-product-card__body">
            <div class="dg-product-card__heading">
              <h3><a href="${href}">${name}</a></h3>
              ${discount ? `<span class="dg-product-card__discount">−${discount}%</span>` : ""}
            </div>
            <div class="dg-product-card__footer">
              <div class="dg-product-card__prices${Math.max(oldPrice || 0, Number(p.price)) >= 1000 ? " is-long" : ""}">
                <strong>${price} ₼</strong>
                ${oldPrice > Number(p.price) ? `<s>${oldPrice.toFixed(2).replace(".", ",")} ₼</s>` : ""}
              </div>
              <a class="dg-product-card__detail" href="${href}" aria-label="${name}"><svg class="dg-icon" aria-hidden="true"><use href="/assets/icons/lucide.svg#arrow-right"></use></svg></a>
            </div>
          </div>
        </article>`;
      })
      .join("");
    html = html.replace(
      /(<div\b[^>]*data-all-grid[^>]*>)[\s\S]*?<\/div>/,
      (_, opening) => opening + cards + "</div>",
    );
  }
  title = (title.includes(brand) ? title : title + " · " + brand).slice(0, 110);
  description = description.slice(0, 180);
  html = html
    .replace(/<title>[\s\S]*?<\/title>/i, "")
    .replace(
      /<meta\b[^>]*(?:name\s*=\s*["'](?:description|robots|twitter:[^"']+|google-site-verification)["']|property\s*=\s*["']og:[^"']+["'])[^>]*>/gi,
      "",
    )
    .replace(/<link\b[^>]*rel=["']canonical["'][^>]*>/gi, "");
  const e = escapeHtml;
  const tags = `<title>${e(title)}</title><meta name="description" content="${e(description)}"><link rel="canonical" href="${e(canonical)}"><meta name="robots" content="${indexable ? "index,follow" : "noindex,nofollow"}"><meta property="og:type" content="${product ? "product" : "website"}"><meta property="og:locale" content="az_AZ"><meta property="og:site_name" content="${e(brand)}"><meta property="og:title" content="${e(title)}"><meta property="og:description" content="${e(description)}"><meta property="og:url" content="${e(canonical)}"><meta property="og:image" content="${e(image)}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${e(title)}"><meta name="twitter:description" content="${e(description)}"><meta name="twitter:image" content="${e(image)}">`;
  const verification = /^[a-zA-Z0-9_-]{10,200}$/.test(
    settings.searchConsoleVerification || "",
  )
    ? `<meta name="google-site-verification" content="${e(settings.searchConsoleVerification)}">`
    : "";
  const ld = schema.length
    ? `<script type="application/ld+json"${nonce ? ` nonce="${e(nonce)}"` : ""}>${JSON.stringify({ "@context": "https://schema.org", "@graph": schema }).replace(/</g, "\\u003c")}</script>`
    : "";
  let preload = "";
  if (product) preload = `<link rel="preload" as="image" href="${e(image)}">`;
  else if (path === "/") {
    const banner = data.hero.banners[0];
    if (banner && /^[a-z0-9-]+$/.test(banner.image || "")) {
      const stem = "/assets/images/hero/" + banner.image,
        format = html.includes('name="digione-avif"') ? "avif" : "webp";
      preload = `<link rel="preload" as="image" type="image/${format}" href="${stem}-960.${format}" imagesrcset="${[640, 960, 1664].map((w) => `${stem}-${w}.${format} ${w}w`).join(", ")}" imagesizes="(max-width:900px) 100vw, (max-width:1199px) 75vw, 60vw">`;
    } else if (banner?.image)
      preload = `<link rel="preload" as="image" href="${e(absolute(banner.image))}">`;
  }
  return html.replace(
    "</head>",
    tags + verification + ld + preload + "</head>",
  );
}
export function sitemap(data) {
  const urls = new Set([
    "/",
    "/endirimler",
    "/populyar",
    "/kateqoriya",
    "/xeberler",
    "/haqqimizda",
    "/melumat/topic=terms",
    "/melumat/topic=privacy",
    "/legal",
    ...data.products
      .filter((p) => !p.isSample)
      .map((p) => new URL(p.url, config.origin).pathname),
    ...data.categories.map((c) => c.url || "/category/" + categorySlug(c)),
  ]);
  return (
    '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    [...urls]
      .map((p) => `<url><loc>${escapeHtml(absolute(p))}</loc></url>`)
      .join("") +
    "</urlset>"
  );
}
export function robots() {
  return (
    "User-agent: *\n" +
    [
      "/api/",
      ...(config.adminHostname ? [] : ["/admin"]),
      "/support-admin",
      "/profile",
      "/profil",
      "/balance",
      "/bonuses",
      "/cart",
      "/checkout",
      "/favorites",
      "/login",
      "/register",
      "/reset-password",
      "/forgot-password",
      "/streamer",
      "/widget/",
      "/backend",
      "/prerender/",
    ]
      .map((p) => "Disallow: " + p)
      .join("\n") +
    "\nSitemap: " +
    absolute("/sitemap.xml") +
    "\n"
  );
}
