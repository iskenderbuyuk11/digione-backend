import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { pool, transaction } from "../src/db.js";
import { frontendRoot, config } from "../src/config.js";
import { modules } from "../src/modules.js";
export async function seed(db = pool) {
  if(config.sandbox){
    const marker=(await db.query("SELECT mode,current_database() AS name FROM deployment_environment WHERE singleton")).rows[0];
    if(marker?.mode!=="sandbox" || !/_sandbox$/i.test(marker.name))throw new Error("Sandbox seed database marker mismatch.");
  }
  if(process.env.NODE_ENV==="production" && process.env.DIGIONE_ENV!=="sandbox")throw new Error("Production mühitində nümunə seed məlumatlarının yaradılması bloklanıb.");
  const state = {};
  for (const file of [
    "products-data",
    "hero-data",
    "marquee-data",
    "category-sections-data",
    "community-data",
  ])
    vm.runInNewContext(
      await fs.readFile(
        path.join(frontendRoot, "assets/js", file + ".js"),
        "utf8",
      ),
      { window: state },
      { timeout: 2000 },
    );
  const all = Object.fromEntries(
    modules.map((m) => [m.id, ["read", "create", "update", "delete"]]),
  );
  const permission = (ids) =>
    Object.fromEntries(
      ids.map((id) => [id, ["read", "create", "update", "delete"]]),
    );
  const roles = [
    ["super_admin", "Super Admin", all, true],
    [
      "administrator",
      "Administrator",
      Object.fromEntries(
        Object.entries(all).filter(([k]) => !["administrators"].includes(k)),
      ),
      false,
    ],
    [
      "product_manager",
      "Məhsul meneceri",
      permission([
        "products",
        "categories",
        "subcategories",
        "inventory",
        "discounts",
        "coupons",
      ]),
      false,
    ],
    [
      "order_manager",
      "Sifariş meneceri",
      permission([
        "orders",
        "demo-orders",
        "payments",
        "inventory",
        "customers",
      ]),
      false,
    ],
    [
      "support_agent",
      "Müştəri dəstəyi",
      permission([
        "support",
        "reviews",
        "customers",
        "orders",
        "notifications",
      ]),
      false,
    ],
    [
      "content_manager",
      "Kontent meneceri",
      permission([
        "banners",
        "marquee",
        "mood",
        "home",
        "news",
        "benefits",
        "faq",
        "header",
        "footer",
      ]),
      false,
    ],
  ];
  await transaction(async (client) => {
    for (const [id, name, permissions, protectedRole] of roles)
      await client.query(
        "INSERT INTO roles(id,name,permissions,protected) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
        [id, name, permissions, protectedRole],
      );
    const put = async (collection, data, id = data.id || "main") => {
      await client.query(
        "INSERT INTO entities(collection,id,data,position) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
        [collection, id, data, Number(data.order || 0)],
      );
    };
    for (const category of state.DigioneCategories)
      await put("categories", {
        ...category,
        showSection: false,
        count: 6,
        parentId: "",
      });
    for (const product of state.DigioneProducts)
      await put("products", {
        ...product,
        image: /^[a-z0-9-]+$/.test(product.image)
          ? `assets/images/products/${product.image}-800.webp`
          : product.image,
        gallery: [],
        costPrice: 0,
        stock: 0,
        lowStockThreshold: 5,
        variants: [],
        delivery: "manual",
        isSample: true,
      });
    for (const banner of state.DigioneHeroData.banners)
      await put("banners", {
        ...banner,
        isSample: true,
        image: `assets/images/hero/${banner.image}-1664.webp`,
        buttonText: "İndi kəşf et",
      });
    for (const item of state.DigioneMarquee.items) await put("marquee", item);
    for (const collection of ["reviews", "news", "benefits", "faq"])
      for (const item of state.DigioneCommunityData[collection])
        await put(collection, {
          ...item,
          ...(collection === "news" ? { isSample: true } : {}),
          bodyHtml:
            collection === "news"
              ? (item.body || [])
                  .map(
                    (p) =>
                      `<p>${p.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</p>`,
                  )
                  .join("")
              : undefined,
        });
    for (const [id, page] of Object.entries(state.DigioneCommunityData.pages))
      await put(
        "pages",
        id === "about"
          ? {
              ...page,
              paragraphs: [
                "Digione oyun valyutalarını, hədiyyə kartlarını və rəqəmsal abunəlikləri bir araya gətirən platformadır.",
                "Məhsulun qiyməti, regionu və stok vəziyyəti məhsul səhifəsində göstərilir. Hesaba daxil olduqda səbət və seçilmişlər hesabınıza bağlı saxlanılır.",
                "Yalnız aktiv edilmiş ödəniş üsulları sifariş zamanı göstərilir. Sifarişinizin statusunu şəxsi hesabda izləyə bilərsiniz.",
              ],
            }
          : page,
        id,
      );
    const footer = state.DigioneCommunityData.footer;
    await put("footer", {
      about: footer.about,
      ...footer.contact,
      columns: footer.columns,
      socials: footer.socials,
      paymentMethods: [],
      copyright: "© 2026 Digione.az. Bütün hüquqlar qorunur.",
      newsletterTitle: "Fürsətləri qaçırma!",
      newsletterDescription:
        "Yeni məhsullar və xüsusi kampaniyalardan ilk sən xəbərdar ol.",
    });
    await put("header", {
      name: "Digione.az",
      tagline: "Rəqəmsal dünyan, bir ünvanda.",
      placeholder: "Məhsul axtar...",
      logo: "assets/brands/digione-logo.png",
      favicon: "assets/icons/favicon.svg",
      popularCategoryIds: state.DigioneCategories.slice(0, 9).map((c) => c.id),
      links: [],
    });
    await put("settings", {
      name: "Digione.az",
      description: "Rəqəmsal dünyan, bir ünvanda.",
      currency: "AZN",
      brandColor: "#FFD600",
      brandBackground: "#0c0c0c",
      registrationActive: true,
      maintenance: false,
      maintenanceMessage: "Sayt yenilənir. Bir az sonra yenidən yoxlayın.",
      emailEnabled: false,
      manualPayments: false,
      paymentInstructions: "",
      notificationsEnabled: true,
      heroInterval: 4000,
      marqueeSpeed: 100,
      marqueeTextColor: "#141414",
      marqueeBackground: "#FFD600",
      marqueeGradient: "#ffdf63",
      marqueeFontSize: 43,
      marqueeItalic: true,
      marqueeBold: true,
      marqueeDirection: "left",
      marqueeActive: true,
    });
    await put("bonus", {
      active: false,
      percent: 0,
      registrationBonus: 0,
      campaignBonus: 0,
      maxSpendPercent: 30,
      minimumSpend: 0,
    });
    const blocks = [
      ["hero", "Reklam banneri", "hero"],
      ["advantages", "Üstünlüklər paneli", "advantages"],
      ["deals", "Endirimli məhsullar", "deals"],
      ["marquee", "Reklam zolağı", "marquee"],
      ["popular", "Populyar məhsullar", "popular"],
      ["categories", "Kateqoriyalar", "categories"],
      ...state.DigioneCategorySections.map((s) => [
        `shelf-${s.categoryId}`,
        s.title,
        "shelf",
        s,
      ]),
      ["all", "Bütün məhsullar", "all"],
      ["reviews", "Müştəri rəyləri", "reviews"],
      ["news", "Xəbərlər", "news"],
      ["why", "Niyə Digione.az?", "why"],
      ["faq", "Sualınız var?", "faq"],
    ];
    for (let i = 0; i < blocks.length; i++) {
      const [id, title, kind, shelf] = blocks[i];
      await put("home", {
        ...shelf,
        id,
        title,
        kind,
        active: id !== "advantages",
        order: i * 10,
        count: kind === "deals" ? 4 : kind === "all" ? 12 : 6,
        productIds: shelf?.productIds || [],
        categoryId: shelf?.categoryId || "",
        original: true,
      });
    }
    await client.query("SELECT ensure_pubg_categories()");
    const {syncCatalogUrls}=await import('../src/catalog-urls.js');
    await syncCatalogUrls(client,{initial:true});
  }, db);
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await seed();
  await pool.end();
  console.log(
    "Mövcud kataloq və sayt məzmunu ilkin məlumat kimi bazaya köçürüldü. Saxta sifariş və istifadəçi yaradılmadı.",
  );
}
