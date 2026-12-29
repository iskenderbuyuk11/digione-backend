import { z } from "zod";
import sanitizeHtml from "sanitize-html";
import { HttpError } from "./db.js";
import { gameNames } from "./game-catalog.js";
const f = (key, label, type = "text", extra = {}) => ({
  key,
  label,
  type,
  ...extra,
});
const status = f("active", "Aktiv", "boolean", { default: true });
const position = f("order", "Sıralama", "integer", { default: 0 });
const image = f("image", "Şəkil", "image");
const windowFields = [
  f("startsAt", "Başlama vaxtı", "date"),
  f("endsAt", "Bitmə vaxtı", "date"),
];
const selector = (key, label, options, extra = {}) =>
  f(key, label, "select", { options, ...extra });
const products = f("productIds", "Məhsullar", "products");
const fields = {
  products: [
    f("name", "Məhsulun adı", "text", { required: true }),
    image,
    f("loginTopup", "Hesaba giriş ilə yükləmə", "boolean", { default: false }),
    f("gallery", "Əlavə şəkillər", "images"),
    f("categoryId", "Kateqoriya", "categories", { required: true }),
    selector(
      "playerIdRequirement",
      "Oyunçu ID-si tələbi",
      ["auto", "required", "none"],
      { default: "auto" },
    ),
    f("description", "Açıqlama", "textarea"),
    f("slug", "Məhsul URL adı (kiçik latın hərfləri)"),
    f("familySlug", "Variant qrupu (eyni qrup üçün eyni latın adı)"),
    f("familyName", "Ortaq məhsul adı"),
    f("variantLabel", "Bu məhsulun variant adı"),
    f("region", "Region"),
    f("currency", "Məhsul valyutası"),
    f("instructions", "İstifadə təlimatı", "textarea"),
    f("deliveryTime", "Çatdırılma müddəti"),
    f("refundPolicy", "Geri ödəniş qaydaları", "textarea"),
    f("costPrice", "Alış qiyməti (₼)", "money"),
    f("oldPrice", "Satış qiyməti (₼)", "money", { required: true }),
    f("price", "Cari / endirimli qiymət (₼)", "money", { required: true }),
    f("bonus", "Xüsusi bonus (xal)", "integer"),
    f("stock", "Manual ehtiyat", "integer"),
    f("lowStockThreshold", "Az ehtiyat həddi", "integer", { default: 5 }),
    f("variants", "Variantlar", "variants"),
    selector("delivery", "Çatdırılma üsulu", ["manual", "automatic"], {
      default: "manual",
    }),
    selector("isSubscription", "Abunəlik məhsuludur?", ["yes", "no"], {
      default: "no",
    }),
    f("subscriptionDuration", "Abunəlik müddəti", "integer", { default: 1 }),
    selector(
      "subscriptionUnit",
      "Müddət vahidi",
      ["day", "week", "month", "year"],
      { default: "month" },
    ),
    f(
      "subscriptionAutoRenew",
      "Avtomatik yenilənməyə uyğun məhsul (provayder tələb olunur)",
      "boolean",
    ),
    f(
      "subscriptionRenewalPrice",
      "Yenilənmə qiyməti (₼, 0 = alış qiyməti)",
      "money",
    ),
    selector(
      "subscriptionExpiryAction",
      "Müddət bitdikdə hesabın statusu",
      ["expired", "suspended"],
      { default: "expired" },
    ),
    f("seoTitle", "SEO başlığı"),
    f("seoDescription", "SEO açıqlaması", "textarea"),
    f("isSample", "Nümunə məhsuldur", "boolean"),
    f("popular", "Populyar məhsul", "boolean"),
    f("showOnHome", "Ana səhifədə göstər", "boolean", { default: true }),
    status,
    position,
  ],
  categories: [
    f("name", "Kateqoriya adı", "text", { required: true }),
    f("slug", "URL adı (boş saxlasan avtomatik yaranır)"),
    f("description", "Qısa açıqlama", "textarea"),
    f("seoTitle", "SEO başlığı"),
    f("seoDescription", "SEO açıqlaması", "textarea"),
    f("logo", "Loqo", "image"),
    image,
    selector("adminIcon", "Paneldə kateqoriya ikonu", [
      "", "gamepad-2", "gift", "wallet-cards", "music-2", "headphones", "clapperboard",
      "code-xml", "crosshair", "shopping-bag", "star", "globe", "blocks"
    ], {default: ""}),
    selector("game", "Oyun inteqrasiyası", ["", ...Object.keys(gameNames)], {
      default: "",
    }),
    f("showSection", "Ana səhifədə ayrıca bölmə", "boolean"),
    f("count", "Göstəriləcək məhsul sayı", "integer", { default: 6 }),
    products,
    status,
    position,
  ],
  discounts: [
    f("name", "Kampaniya adı", "text", { required: true }),
    selector("type", "Endirim növü", ["percent", "fixed"], {
      default: "percent",
    }),
    f("value", "Faiz / məbləğ", "money", { required: true }),
    products,
    f("categoryIds", "Kateqoriyalar", "categoryList"),
    ...windowFields,
    status,
    position,
  ],
  coupons: [
    f("name", "Daxili ad"),
    f("code", "Promokod", "text", { required: true }),
    selector("type", "Növ", ["percent", "fixed"], { default: "percent" }),
    f("value", "Faiz / məbləğ", "money", { required: true }),
    f("minimum", "Minimum alış (₼)", "money"),
    f("usageLimit", "Ümumi istifadə limiti (0 = limitsiz)", "integer"),
    f("perCustomerLimit", "Bir müştəri üçün limit (0 = limitsiz)", "integer"),
    f("customerId", "Xüsusi müştəri ID-si"),
    products,
    f("categoryIds", "Kateqoriyalar", "categoryList"),
    ...windowFields,
    status,
    position,
  ],
  banners: [
    f("isSample", "Nümunə bannerdir", "boolean"),
    f("mobileImage", "Mobil banner şəkli", "image"),
    f("productId", "Əlaqəli məhsul ID-si"),
    f("title", "Başlıq", "text", { required: true }),
    image,
    f("alt", "Şəkil açıqlaması"),
    f("tag", "Üst başlıq"),
    f("description", "Qısa açıqlama", "textarea"),
    f("buttonText", "Düymə mətni", "text", { default: "İndi kəşf et" }),
    f("href", "Keçid", "url"),
    ...windowFields,
    status,
    position,
  ],
  marquee: [
    ...windowFields,
    f("href", "Kampaniya keçidi", "url"),
    f("campaignId", "Əlaqəli endirim kampaniyasının ID-si"),
    f("text", "Reklam mətni", "text", { required: true }),
    f("icon", "Lucide ikon adı"),
    status,
    position,
  ],
  home: [
    f("title", "Bölmə başlığı", "text", { required: true }),
    selector("kind", "Bölmə", [
      "hero",
      "advantages",
      "deals",
      "marquee",
      "popular",
      "categories",
      "shelf",
      "all",
      "reviews",
      "news",
      "why",
      "faq",
    ]),
    f("categoryId", "Kateqoriya", "categories"),
    products,
    f("count", "Məhsul sayı", "integer", { default: 6 }),
    status,
    position,
  ],
  reviews: [
    f("name", "Müştərinin adı"),
    f("date", "Tarix", "date"),
    selector("rating", "Ulduz sayı", ["1", "2", "3", "4", "5"]),
    f("text", "Rəy", "textarea"),
    selector("status", "Moderasiya", ["pending", "published", "hidden"], {
      default: "pending",
    }),
    f("reply", "Administrator cavabı", "textarea"),
    status,
    position,
  ],
  news: [
    f("isSample", "Nümunə məqalədir", "boolean"),
    f("title", "Başlıq", "text", { required: true }),
    image,
    f("imageAlt", "Şəkil açıqlaması"),
    f("category", "Xəbər kateqoriyası"),
    f("categoryId", "Məhsul kateqoriyası", "categories"),
    f("excerpt", "Qısa açıqlama", "textarea"),
    f("bodyHtml", "Məqalə mətni", "rich"),
    f("seoTitle", "SEO başlığı"),
    f("seoDescription", "SEO açıqlaması", "textarea"),
    f("isSample", "Nümunə xəbərdir", "boolean"),
    selector("status", "Dərc statusu", ["draft", "published", "scheduled"], {
      default: "draft",
    }),
    f("publishAt", "Dərc vaxtı", "date"),
    f("date", "Xəbərin tarixi", "date"),
    status,
    position,
  ],
  benefits: [
    f("title", "Başlıq", "text", { required: true }),
    f("icon", "Lucide ikon adı"),
    f("eyebrow", "Üst yazı"),
    f("text", "Açıqlama", "textarea"),
    f("linkLabel", "Keçid mətni"),
    f("href", "Keçid", "url"),
    status,
    position,
  ],
  faq: [
    f("question", "Sual", "text", { required: true }),
    f("answer", "Cavab", "textarea", { required: true }),
    status,
    position,
  ],
  support: [
    f("subject", "Mövzu", "text", { required: true }),
    f("customerId", "Müştəri ID-si"),
    f("message", "Müraciət", "textarea"),
    selector("status", "Status", ["open", "in_progress", "closed"], {
      default: "open",
    }),
    f("reply", "Cavab", "textarea"),
    status,
    position,
  ],
  header: [
    f("name", "Saytın adı", "text", { default: "Digione.az" }),
    f("logo", "Loqo", "image"),
    f("logoLight", "İşıqlı rejim loqosu", "image"),
    f("logoDark", "Tünd rejim loqosu", "image"),
    f("favicon", "Favicon", "image"),
    f("logoHeight", "Loqo ölçüsü (px)", "integer", { default: 32 }),
    f("tagline", "Şüar"),
    f("placeholder", "Axtarış yazısı"),
    f("popularCategoryIds", "Populyar kateqoriyalar", "categoryList"),
    f("links", "Naviqasiya menyuları", "links"),
    f("sticky", "Sticky Header", "boolean", { default: true }),
    f("headerHeight", "Header hündürlüyü (px)", "integer", { default: 72 }),
    f("backgroundColor", "Fon rəngi"),
    f("textColor", "Mətn rəngi"),
    f("accentColor", "Vurğu rəngi"),
    f("showSearch", "Axtarış çubuğu", "boolean", { default: true }),
    f("showBonusButton", "Bonuslar düyməsi", "boolean", { default: true }),
    f("showCartButton", "Səbət düyməsi", "boolean", { default: true }),
    f("showThemeToggle", "Tema dəyişdirici", "boolean", { default: true }),
    f("showSubnav", "Alt naviqasiya zolağı", "boolean", { default: true }),
    f("ctaEnabled", "Xüsusi CTA düyməsi", "boolean", { default: false }),
    f("ctaLabel", "CTA düymə mətni"),
    f("ctaHref", "CTA keçidi", "url"),
    f("mobileSticky", "Mobil Sticky Header", "boolean", { default: true }),
    f("mobileShowSearch", "Mobildə axtarış çubuğu", "boolean", { default: true }),
    f("mobileLogoHeight", "Mobil loqo ölçüsü (px)", "integer", { default: 26 }),
  ],
  footer: [
    f("about", "Brend haqqında", "textarea"),
    f("email", "E-poçt", "email"),
    f("phone", "Telefon"),
    f("hours", "İş saatları"),
    f("isSample", "Əlaqə məlumatları nümunədir", "boolean", { default: true }),
    f("instagram", "Instagram", "url"),
    f("tiktok", "TikTok", "url"),
    f("telegram", "Telegram", "url"),
    f("discord", "Discord", "url"),
    f("whatsapp", "WhatsApp", "url"),
    f("columns", "Footer sütunları", "columns"),
    f("copyright", "Müəllif hüquqları mətni"),
    f("newsletterTitle", "Abunəlik başlığı"),
    f("newsletterDescription", "Abunəlik açıqlaması", "textarea"),
    f("paymentMethods", "Həqiqətən dəstəklənən ödəniş üsulları", "payments"),
    f("showNewsletter", "Abunəlik bölməsi", "boolean", { default: true }),
    f("showBrandColumn", "Brend sütunu", "boolean", { default: true }),
    f("showSocials", "Sosial şəbəkə ikonları", "boolean", { default: true }),
    f("showContactColumn", "Əlaqə sütunu", "boolean", { default: true }),
    f("showSupportButton", "Canlı dəstək düyməsi", "boolean", { default: true }),
    f("showPayments", "Ödəniş üsulu ikonları", "boolean", { default: true }),
    f("backgroundColor", "Fon rəngi"),
    f("textColor", "Mətn rəngi"),
    f("accentColor", "Vurğu rəngi"),
    f("fontSize", "Şrift ölçüsü (px)", "integer", { default: 14 }),
    f("paddingY", "Şaquli boşluq (px)", "integer", { default: 48 }),
    f("columnGap", "Sütun aralığı (px)", "integer", { default: 32 }),
    f("mobileAccordion", "Mobildə akkordeon sütunlar", "boolean", { default: true }),
    f("mobileCenterAlign", "Mobildə mərkəzləşdirilmiş görünüş", "boolean", { default: false }),
  ],
  settings: [
    f("name", "Saytın adı", "text", { default: "Digione.az" }),
    f("description", "Sayt açıqlaması", "textarea"),
    f("logo", "Loqo", "image"),
    f("logoLight", "İşıqlı rejim loqosu", "image"),
    f("logoDark", "Tünd rejim loqosu", "image"),
    f("favicon", "Favicon", "image"),
    selector("currency", "Valyuta", ["AZN"], { default: "AZN" }),
    f("brandColor", "Əsas brend rəngi", "color", { default: "#f6cf32" }),
    f("brandBackground", "Qaranlıq rejimin fon rəngi", "color", {
      default: "#0c0c0c",
    }),
    f("seoTitle", "SEO başlığı"),
    f("seoDescription", "SEO açıqlaması", "textarea"),
    f("registrationActive", "Qeydiyyat aktivdir", "boolean", { default: true }),
    f("emailEnabled", "E-poçt göndərişi", "boolean"),
    f("notificationsEnabled", "Daxili bildirişlər", "boolean", {
      default: true,
    }),
    f("manualPayments", "Manual ödəniş / bank köçürməsi", "boolean"),
    f(
      "sandboxPaymentsActive",
      "Test ödənişi (yalnız texniki rejimdə)",
      "boolean",
      { default: false },
    ),
    f("searchConsoleVerification", "Google Search Console təsdiq kodu"),
    f("seoImage", "SEO paylaşım şəkli", "image"),
    f("demoCheckoutActive", "Sürətli alış üçün demo ödəniş", "boolean", {
      default: true,
    }),
    f("paymentInstructions", "Ödəniş təlimatları", "textarea"),
    f("heroInterval", "Slider müddəti (ms)", "integer", { default: 4000 }),
    f("marqueeSpeed", "Zolaq sürəti (px/s)", "integer", { default: 100 }),
    f("marqueeTextColor", "Zolaq mətn rəngi", "color", { default: "#141414" }),
    f("marqueeBackground", "Zolaq fon rəngi", "color", { default: "#f6cf32" }),
    f("marqueeGradient", "Zolaq gradientinin ikinci rəngi", "color", {
      default: "#ffdf63",
    }),
    f("marqueeFontSize", "Zolaq şrift ölçüsü", "integer", { default: 43 }),
    f("marqueeItalic", "Maili şrift", "boolean", { default: true }),
    f("marqueeBold", "Qalın şrift", "boolean", { default: true }),
    selector("marqueeDirection", "Zolağın istiqaməti", ["left", "right"], {
      default: "left",
    }),
    f("marqueeActive", "Reklam zolağı aktivdir", "boolean", { default: true }),
    f("streamersActive", "Digione Yayımçıları bölməsi aktivdir", "boolean", { default: false }),
  ],
  "live-support": [
    f("enabled", "Canlı dəstək aktivdir", "boolean", { default: true }),
    f("aiEnabled", "AI dəstəyi aktivdir", "boolean", { default: true }),
    f("operatorsEnabled", "Operator dəstəyi aktivdir", "boolean", {
      default: true,
    }),
    f("welcome", "Qarşılama mesajı", "textarea"),
    f("offlineMessage", "Operator olmadıqda göstərilən mesaj", "textarea"),
    f("hoursEnabled", "İş saatlarını tətbiq et (Bakı)", "boolean"),
    f("opensAt", "Başlama saatı (SS:DD)", "text", { default: "09:00" }),
    f("closesAt", "Bitmə saatı (SS:DD)", "text", { default: "21:00" }),
  ],
  mood: [
    f("enabled", "Fon musiqisi aktivdir", "boolean", { default: true }),
    f("volume", "Başlanğıc səs səviyyəsi (0–100)", "integer", { default: 30 }),
    f("superTitle", "Mahnının adı"),
    f("superTrack", "Mahnı (MP3)", "audio"),
    f("chimeEnabled", "Bildiriş səsi aktivdir", "boolean", { default: true }),
    f("chimeTrack", "Bildiriş səsi (MP3, ilk 2,6 saniyə)", "audio"),
    f("chimeVolume", "Bildiriş səsinin səviyyəsi (0–100)", "integer", { default: 45 }),
  ],
  bonus: [
    f("active", "Bonus sistemi aktivdir", "boolean"),
    f("percent", "Alışdan bonus faizi", "money"),
    f("registrationBonus", "Qeydiyyat bonusu (xal)", "integer"),
    f("campaignBonus", "Tamamlanmış alış üçün kampaniya bonusu", "integer"),
    f("maxSpendPercent", "Maksimum bonusla ödəniş faizi", "money", {
      default: 30,
    }),
    f("minimumSpend", "Minimum istifadə (xal)", "integer"),
    ...[["standard", "Standart", 0], ["premium", "Premium", 100], ["elite", "Elite", 500], ["vip", "VIP", 1500]].flatMap(([id, title, limit]) => [
      ...(id === "standard" ? [] : [f(id + "Threshold", title + " — minimum tamamlanmış alış (AZN)", "money", { default: limit })]),
      f(id + "BonusPercent", title + " — əlavə alış bonusu (%)", "money", { default: 0 }),
      f(id + "DiscountPercent", title + " — əlavə endirim (%)", "money", { default: 0 }),
    ]),
  ],
};
fields.subcategories = [
  f("parentId", "Əsas kateqoriya", "categories", {
    required: true,
    rootsOnly: true,
  }),
  ...fields.categories.filter(
    (field) => !["showSection", "count", "productIds"].includes(field.key),
  ),
];
const definition = (id, title, icon, group, opts = {}) => ({
  id,
  title,
  icon,
  group,
  fields: fields[id] || [],
  ...opts,
});
export const modules = [
  ...[
    ["legal-documents", "Hüquqi sənədlər", "file-text"],
    ["legal-contracts", "Müqavilələr", "file-check"],
    ["legal-versions", "Sənəd versiyaları", "history"],
    ["legal-acceptances", "İstifadəçi razılıqları", "shield-check"],
    ["legal-cookies", "Cookie tənzimləmələri", "settings"],
    ["legal-company", "Fərdi sahibkar rekvizitləri", "contact"],
    ["legal-audit", "Hüquqi audit tarixçəsi", "history"],
  ].map(([id, title, icon]) => definition(id, title, icon, "Hüquqi idarəetmə")),
  definition("dashboard", "İdarəetmə paneli", "layout-dashboard", "Əsas", {
    readonly: true,
  }),
  definition("analytics", "Analitika", "trending-up", "Əsas", {
    readonly: true,
  }),
  definition("products", "Məhsullar", "shopping-bag", "Mağaza idarəetməsi", {
    sortable: true,
  }),
  definition("categories", "Kateqoriyalar", "grid-2x2", "Mağaza idarəetməsi", {
    sortable: true,
  }),
  definition(
    "subcategories",
    "Alt kateqoriyalar",
    "layers-2",
    "Mağaza idarəetməsi",
    {
      sortable: true,
    },
  ),
  definition("orders", "Sifarişlər", "package-check", "Mağaza idarəetməsi", {
    special: true,
  }),
  definition(
    "demo-orders",
    "Demo sifarişlər",
    "shopping-bag",
    "Mağaza idarəetməsi",
    {
      special: true,
      readonly: true,
    },
  ),
  definition("sandbox-payments", "Demo ödənişlər", "wallet-cards", "Maliyyə", {
    special: true,
    readonly: true,
    superOnly: true,
  }),
  definition(
    "product-subscriptions",
    "Abunəliklər",
    "clock",
    "Mağaza idarəetməsi",
    { special: true },
  ),
  definition("payments", "Ödənişlər", "wallet-cards", "Mağaza idarəetməsi", {
    readonly: true,
  }),
  definition("families", "Ailələr", "users-round", "İstifadəçilər", { special: true }),
  definition("family-bonuses", "Ailə bonusları", "gift", "İstifadəçilər", { special: true }),
  definition("gifts", "Hədiyyə əməliyyatları", "gift", "Mağaza idarəetməsi", { special: true }),
  definition("upsell", "Əlavə məhsul təklifləri", "shopping-bag", "Mağaza idarəetməsi", { special: true }),
  definition("telegram-catalog", "Telegram məhsul bildirişləri", "message-circle", "Sistem", { special: true, superOnly: true }),
  definition("telegram-orders", "Telegram sifariş botu", "message-circle", "Sistem", { special: true, superOnly: true }),
  definition("discounts", "Endirimlər", "badge-percent", "Mağaza idarəetməsi"),
  definition("coupons", "Promokodlar", "gift", "Mağaza idarəetməsi"),
  definition(
    "inventory",
    "Məhsul ehtiyatları",
    "layers-2",
    "Mağaza idarəetməsi",
    { special: true },
  ),
  definition("customers", "Müştərilər", "user-round-plus", "İstifadəçilər", {
    special: true,
  }),
  definition("bonus", "Bonus sistemi", "gift", "İstifadəçilər", {
    singleton: true,
  }),
  definition("rewards", "Mükafatlar", "trophy", "İstifadəçilər", {
    special: true,
  }),
  definition("reviews", "Müştəri rəyləri", "star", "İstifadəçilər"),
  definition("streamers", "Yayımçılar", "users-round", "İstifadəçilər", {
    special: true,
  }),
  definition(
    "streamer-widgets",
    "Streamer Widgetlər",
    "clapperboard",
    "Sayt idarəetməsi",
    { special: true },
  ),
  definition("wheel", "Şans çarxı", "gift", "Sayt idarəetməsi", {
    special: true,
  }),
  definition(
    "support-operators",
    "Dəstək operatorları",
    "users-round",
    "İstifadəçilər",
    { special: true, superOnly: true },
  ),
  definition("live-support", "Canlı dəstək", "headset", "İstifadəçilər", {
    singleton: true,
  }),
  definition("support", "Dəstək müraciətləri", "headset", "İstifadəçilər"),
  definition(
    "banners",
    "Reklam bannerləri",
    "clapperboard",
    "Sayt idarəetməsi",
    { sortable: true },
  ),
  definition("marquee", "Reklam zolağı", "zap", "Sayt idarəetməsi", {
    sortable: true,
  }),
  definition("home", "Ana səhifə bölmələri", "layers-2", "Sayt idarəetməsi", {
    sortable: true,
  }),
  definition("news", "Xəbərlər", "clapperboard", "Sayt idarəetməsi"),
  definition("benefits", "Niyə biz?", "sparkles", "Sayt idarəetməsi", {
    sortable: true,
  }),
  definition(
    "faq",
    "Tez-tez verilən suallar",
    "message-circle",
    "Sayt idarəetməsi",
    { sortable: true },
  ),
  definition("mood", "Musiqi və bildiriş səsləri", "music-2", "Sayt idarəetməsi", {
    singleton: true,
  }),
  definition("header", "Header", "layers-2", "Sayt idarəetməsi", {
    singleton: true,
  }),
  definition("footer", "Footer", "layers-2", "Sayt idarəetməsi", {
    singleton: true,
  }),
  definition("mail", "Mail mərkəzi", "mail", "Sistem", {special:true}),
  definition("notifications", "Bildirişlər", "mail", "Sistem", {
    special: true,
  }),
  definition("administrators", "Administratorlar", "shield-check", "Sistem", {
    special: true,
  }),
  definition("audit", "Fəaliyyət tarixçəsi", "clock", "Sistem", {
    readonly: true,
  }),
  definition("settings", "Tənzimləmələr", "sliders-horizontal", "Sistem", {
    singleton: true,
  }),
  definition(
    "developer-access",
    "Developer yoxlaması",
    "shield-check",
    "Sistem",
    { special: true, superOnly: true },
  ),
  definition(
    "security-history",
    "Təhlükəsizlik mərkəzi",
    "shield-alert",
    "Sistem",
    { special: true, readonly: true, superOnly: true },
  ),
];
export const moduleMap = new Map(modules.map((m) => [m.id, m]));
export const supportRoleIds = ["support_operator", "support_agent"];
export const actions = ["read", "create", "update", "delete", "publish"];
export const can = (actor, module, action = "read") =>
  !!actor &&
  (!moduleMap.get(module)?.superOnly || actor.role_id === "super_admin") &&
  (actor.role_id === "super_admin" ||
    actor.permissions?.[module]?.includes(action));
export function requirePermission(module, action = "read") {
  return (req, res, next) =>
    can(req.admin, module, action)
      ? next()
      : next(
          new HttpError(
            req.admin ? 403 : 401,
            req.admin
              ? "Bu əməliyyat üçün səlahiyyət yoxdur."
              : "Hesaba daxil olun.",
          ),
        );
}
export const safeUrl = (value) => {
  if (!value) return true;
  if (
    typeof value !== "string" ||
    /[\s\\\0]/.test(value) ||
    value.startsWith("//")
  )
    return false;
  try {
    return ["http:", "https:", "mailto:", "tel:"].includes(
      new URL(value, "https://digione.invalid/").protocol,
    );
  } catch {
    return false;
  }
};
export function validateEntity(collection, input, existing = {}) {
  if (collection === "categories" && (input?.parentId || existing.parentId))
    throw new HttpError(
      422,
      "Alt kateqoriyaları Alt kateqoriyalar bölməsindən idarə edin.",
    );
  const module = moduleMap.get(collection);
  if (!module || !module.fields.length)
    throw new HttpError(404, "Bölmə tapılmadı.");
  const shape = {};
  for (const field of module.fields) {
    let schema;
    if (["money", "integer"].includes(field.type))
      schema = z.coerce.number().finite().min(0).max(100000000);
    else if (field.type === "boolean") schema = z.boolean();
    else if (["images", "products", "categoryList"].includes(field.type))
      schema = z.array(z.string().max(2048)).max(200);
    else if (["variants", "links", "columns", "payments"].includes(field.type))
      schema = z.array(z.record(z.string(), z.unknown())).max(100);
    else
      schema = (field.key === "rating" ? z.coerce.string() : z.string()).max(
        field.type === "rich"
          ? 200000
          : field.type === "textarea"
            ? 12000
            : 2048,
      );
    if (field.type === "integer") schema = schema.int();
    if (field.required && schema instanceof z.ZodString)
      schema = schema.min(1, `${field.label} tələb olunur.`);
    shape[field.key] = schema.optional();
  }
  if (collection === "live-support") {
    for (const key of ["opensAt", "closesAt"])
      shape[key] = z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .optional();
  }
  const result = z.object(shape).safeParse(input);
  if (!result.success)
    throw new HttpError(
      422,
      result.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join(" · "),
    );
  const value = { ...existing, ...result.data };
  if (
    ["categories", "subcategories", "products"].includes(collection) &&
    value.slug &&
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.slug)
  )
    throw new HttpError(
      422,
      "URL adı yalnız kiçik latın hərfləri, rəqəm və tiredən ibarət olmalıdır.",
    );
  for (const key of ["__proto__", "prototype", "constructor"])
    if (Object.hasOwn(input, key))
      throw new HttpError(422, "Məlumatın açarları etibarlı deyil.");
  for (const field of module.fields) {
    if (value[field.key] === undefined)
      value[field.key] =
        field.default ??
        (["boolean"].includes(field.type)
          ? false
          : ["money", "integer"].includes(field.type)
            ? 0
            : [
                  "images",
                  "products",
                  "categoryList",
                  "variants",
                  "links",
                  "columns",
                  "payments",
                ].includes(field.type)
              ? []
              : "");
    if (
      field.required &&
      (value[field.key] === "" || value[field.key] === undefined)
    )
      throw new HttpError(422, `${field.label} tələb olunur.`);
    if (
      field.type === "select" &&
      value[field.key] !== "" &&
      !field.options.includes(String(value[field.key]))
    )
      throw new HttpError(422, `${field.label}: seçim yanlışdır.`);
    if (
      field.type === "color" &&
      !/^#[a-f0-9]{6}$/i.test(value[field.key] || "")
    )
      throw new HttpError(422, `${field.label}: rəng yanlışdır.`);
    if (field.type === "url" && !safeUrl(value[field.key]))
      throw new HttpError(422, `${field.label}: keçid yanlışdır.`);
    if (
      field.type === "audio" &&
      value[field.key] &&
      (!safeUrl(value[field.key]) ||
        !/^(?:https:\/\/[^\s]+|\/(?:uploads\/audio|assets\/audio)\/[^\s?#]+)\.mp3(?:\?[^\s]*)?$/i.test(
          value[field.key],
        ))
    )
      throw new HttpError(
        422,
        `${field.label}: MP3 faylı və ya birbaşa HTTPS MP3 ünvanı seçin.`,
      );
    if (
      field.type === "image" &&
      value[field.key] &&
      (!/^(?:https:\/\/|\/?assets\/|\/?uploads\/)/.test(value[field.key]) ||
        !safeUrl(value[field.key]))
    )
      throw new HttpError(422, "Şəkil yolu etibarlı deyil.");
    if (
      field.type === "images" &&
      value[field.key].some(
        (url) =>
          !safeUrl(url) ||
          !/^(?:https:\/\/|\/?assets\/|\/?uploads\/)/.test(url),
      )
    )
      throw new HttpError(422, "Əlavə şəkillərin yolları etibarlı deyil.");
    if (
      field.type === "date" &&
      value[field.key] &&
      !Number.isFinite(Date.parse(value[field.key]))
    )
      throw new HttpError(422, `${field.label}: tarix yanlışdır.`);
  }
  if (
    value.startsAt &&
    value.endsAt &&
    new Date(value.startsAt) >= new Date(value.endsAt)
  )
    throw new HttpError(
      422,
      "Bitmə tarixi başlama tarixindən sonra olmalıdır.",
    );
  function checkNested(value, depth = 0) {
    if (depth > 8) throw new HttpError(422, "İç-içə sahələr çox dərindir.");
    if (Array.isArray(value)) {
      if (value.length > 200) throw new HttpError(422, "Siyahı çox uzundur.");
      for (const item of value) checkNested(item, depth + 1);
    } else if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        if (["__proto__", "constructor", "prototype"].includes(key))
          throw new HttpError(422, "Məlumat açarı etibarlı deyil.");
        if (
          ["href", "url", "logo"].includes(key) &&
          typeof item === "string" &&
          !safeUrl(item)
        )
          throw new HttpError(
            422,
            "Daxili keçid və ya şəkil yolu etibarlı deyil.",
          );
        checkNested(item, depth + 1);
      }
    }
  }
  for (const field of module.fields)
    if (["variants", "links", "columns", "payments"].includes(field.type))
      checkNested(value[field.key]);
  if (collection === "products") {
    if (value.isSubscription === "yes") {
      const d = value.subscriptionDuration;
      if (
        !Number.isInteger(d) ||
        d < 1 ||
        d > 3650 ||
        (value.subscriptionUnit === "year" && d > 10) ||
        (value.subscriptionUnit === "month" && d > 120) ||
        !["day", "week", "month", "year"].includes(value.subscriptionUnit) ||
        !["expired", "suspended"].includes(value.subscriptionExpiryAction)
      )
        throw new HttpError(422, "Abunəlik müddəti və statusu etibarlı deyil.");
      value.subscriptionRenewalPrice =
        Math.round(value.subscriptionRenewalPrice * 100) / 100;
      if (
        value.subscriptionRenewalPrice > 1000000 ||
        (value.subscriptionRenewalPrice > 0 &&
          value.subscriptionRenewalPrice < value.costPrice)
      )
        throw new HttpError(
          422,
          "Yenilənmə qiyməti maya dəyərindən aşağı və ya limitdən böyük ola bilməz.",
        );
    }
    if (
      value.familySlug &&
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.familySlug)
    )
      throw new HttpError(422, "Ortaq URL adı etibarlı deyil.");
    if (!(value.price >= 0.01) || value.oldPrice < value.price)
      throw new HttpError(
        422,
        "Cari qiymət müsbət və satış qiymətindən böyük olmamalıdır.",
      );
    for (const key of ["price", "oldPrice", "costPrice"])
      value[key] = Math.round(value[key] * 100) / 100;
    value.discount = Math.round(
      ((value.oldPrice - value.price) / value.oldPrice) * 100,
    );
    if (value.slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.slug))
      throw new HttpError(
        422,
        "URL adı yalnız kiçik latın hərfləri, rəqəm və tiredən ibarət olmalıdır.",
      );
    if (value.costPrice > value.price)
      throw new HttpError(422, "Cari qiymət maya dəyərindən aşağı ola bilməz.");
    const variants = z
      .array(
        z.object({
          name: z.string().trim().min(1).max(120),
          sku: z.string().trim().min(1).max(100),
          price: z.coerce.number().min(0.01).max(1000000),
          stock: z.coerce.number().int().min(0).max(10000000),
          oldPrice: z.coerce.number().positive().max(1000000).optional(),
          costPrice: z.coerce.number().min(0).max(1000000).optional(),
          image: z.string().max(2048).optional(),
          region: z.string().max(100).optional(),
          currency: z.string().max(20).optional(),
          bonus: z.number().int().min(0).max(1000000).optional(),
          active: z.boolean().optional(),
        }),
      )
      .max(200)
      .safeParse(value.variants);
    if (
      !variants.success ||
      new Set(value.variants.map((v) => v.sku)).size !== value.variants.length
    )
      throw new HttpError(
        422,
        "Variantların adı, unikal SKU-su, müsbət qiyməti və mənfi olmayan ehtiyatı tələb olunur.",
      );
    if (
      variants.data.some(
        (v) =>
          (v.oldPrice !== undefined && v.oldPrice < v.price) ||
          (v.costPrice ?? value.costPrice) > v.price ||
          (v.image && !safeUrl(v.image)),
      )
    )
      throw new HttpError(
        422,
        "Variantın qiyməti, maya dəyəri və şəkil keçidini yoxlayın.",
      );
    value.variants = variants.data.map((v) => ({
      ...v,
      price: Math.round(v.price * 100) / 100,
    }));
  }
  if (
    ["discounts", "coupons"].includes(collection) &&
    value.type === "percent" &&
    value.value > 100
  )
    throw new HttpError(422, "Faiz 100-dən böyük ola bilməz.");
  if (collection === "coupons") value.code = value.code.trim().toUpperCase();
  if (collection === "header" || collection === "footer") {
    for (const colorKey of ["backgroundColor", "textColor", "accentColor"]) {
      if (value[colorKey] && !/^#[a-f0-9]{6}$/i.test(value[colorKey]))
        throw new HttpError(422, "Rəng dəyəri #RRGGBB formatında olmalıdır.");
    }
  }
  if (collection === "header") {
    if (
      value.logoHeight < 20 ||
      value.logoHeight > 64 ||
      value.headerHeight < 56 ||
      value.headerHeight > 104 ||
      value.mobileLogoHeight < 18 ||
      value.mobileLogoHeight > 48
    )
      throw new HttpError(
        422,
        "Header ölçü parametrləri icazə verilən aralıqda deyil.",
      );
  }
  if (collection === "footer") {
    if (
      value.fontSize < 12 ||
      value.fontSize > 18 ||
      value.paddingY < 24 ||
      value.paddingY > 96 ||
      value.columnGap < 16 ||
      value.columnGap > 64
    )
      throw new HttpError(
        422,
        "Footer şrift və boşluq parametrləri icazə verilən aralıqda deyil.",
      );
    value.columns = value.columns.map((column, index) => ({
      ...column,
      id: `column-${index}`,
    }));
  }
  if (collection === "reviews")
    value.rating = Number(value.rating || existing.rating || 0);
  if (collection === "news") {
    if (value.status === "scheduled" && !value.publishAt)
      throw new HttpError(
        422,
        "Planlaşdırılmış xəbər üçün dərc vaxtını daxil edin.",
      );
    value.bodyHtml = sanitizeHtml(value.bodyHtml || "", {
      allowedTags: [
        "p",
        "br",
        "strong",
        "b",
        "em",
        "i",
        "u",
        "h2",
        "h3",
        "ul",
        "ol",
        "li",
        "blockquote",
        "a",
      ],
      allowedAttributes: { a: ["href", "title", "rel"] },
      allowedSchemes: ["http", "https", "mailto"],
      transformTags: {
        a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer" }),
      },
    });
    value.body = sanitizeHtml(value.bodyHtml, {
      allowedTags: [],
      allowedAttributes: {},
    })
      .split(/\n+/)
      .filter(Boolean);
  }
  if (
    collection === "settings" &&
    (value.heroInterval < 1000 ||
      value.heroInterval > 60000 ||
      value.marqueeSpeed < 10 ||
      value.marqueeSpeed > 500 ||
      value.marqueeFontSize < 16 ||
      value.marqueeFontSize > 100)
  )
    throw new HttpError(
      422,
      "Slider və zolaq parametrləri icazə verilən aralıqda deyil.",
    );
  if (
    collection === "bonus" &&
    (value.percent > 100 || value.maxSpendPercent > 100)
  )
    throw new HttpError(422, "Bonus faizi 0–100 aralığında olmalıdır.");
  if (collection === "bonus") {
    const thresholds = [value.premiumThreshold, value.eliteThreshold, value.vipThreshold].map(v => Math.round(v * 100));
    if (!(thresholds[0] > 0 && thresholds[1] > thresholds[0] && thresholds[2] > thresholds[1]))
      throw new HttpError(422, "Səviyyə limitləri müsbət və artan olmalıdır.");
    for (const id of ["standard", "premium", "elite", "vip"])
      for (const suffix of ["BonusPercent", "DiscountPercent"])
        if (!Number.isFinite(value[id + suffix]) || value[id + suffix] < 0 || value[id + suffix] > 100)
          throw new HttpError(422, "Səviyyə faizləri 0–100 aralığında olmalıdır.");
  }
  if (collection === "mood" && [value.volume, value.chimeVolume].some(v => v < 0 || v > 100))
    throw new HttpError(422, "Səs səviyyəsi 0–100 aralığında olmalıdır.");
  if (collection === "home" && (value.count < 1 || value.count > 60))
    throw new HttpError(422, "Məhsul sayı 1–60 aralığında olmalıdır.");
  return value;
}
