export const gameNames = Object.freeze({
  "pubg-mobile": "PUBG Mobile", "free-fire": "Free Fire", "mobile-legends": "Mobile Legends",
  "genshin-impact": "Genshin Impact", "call-of-duty-mobile": "Call of Duty Mobile",
  "point-blank": "Point Blank", "gta-6": "GTA 6", efootball: "eFootball", roblox: "Roblox",
  "delta-force": "Delta Force", "standoff-2": "Standoff 2", valorant: "Valorant",
  "brawl-stars": "Brawl Stars", "clash-of-clans": "Clash of Clans", "clash-royale": "Clash Royale",
  "hay-day": "Hay Day", "boom-beach": "Boom Beach", steam: "Steam", playstation: "PlayStation",
  weplay: "WePlay", netflix: "Netflix", tiktok: "TikTok", youtube: "YouTube", spotify: "Spotify",
  discord: "Discord", "apple-store": "Apple Store", "google-play": "Google Play", telegram: "Telegram",
  "mico-live": "Mico Live", "bigo-live": "Bigo Live", canva: "Canva",
});
const prefixes = Object.keys(gameNames);
export function categoryAccountGame(category) {
  if (Object.hasOwn(gameNames, category.game)) return category.game;
  const slug = category.slug || "";
  if (slug.startsWith("call-of-duty-")) return "call-of-duty-mobile";
  if (slug.startsWith("ps-plus-")) return "playstation";
  return prefixes.find(key => slug === key || slug.startsWith(key + "-")) || "";
}
export const numericGame = game => ["pubg-mobile","free-fire","mobile-legends","genshin-impact"].includes(game);
