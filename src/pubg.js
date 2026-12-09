import crypto from "node:crypto";
import { fail } from "./db.js";
import { hmac } from "./security.js";

export const pubgLookupReady = () =>
  process.env.PUBG_LOOKUP_PROVIDER === "volsever" &&
  !!process.env.PUBG_LOOKUP_API_KEY;
export function playerId(value) {
  if (typeof value !== "string" || !/^\d{5,20}$/.test(value.trim()))
    fail(422, "PUBG Mobile ID-si 5–20 rəqəmdən ibarət olmalıdır.");
  return value.trim();
}
export async function categoryGame(client, id, category) {
  let game = "",
    current = category,
    seen = new Set([id]);
  while (current) {
    if (current.active === false) fail(422, "Kateqoriya aktiv deyil.");
    if (current.game) game ||= current.game;
    if (!current.parentId) return game;
    if (seen.has(current.parentId))
      fail(422, "Kateqoriya strukturu düzgün deyil.");
    seen.add(current.parentId);
    current = (
      await client.query(
        "SELECT data FROM entities WHERE collection='categories' AND id=$1 AND deleted_at IS NULL",
        [current.parentId],
      )
    ).rows[0]?.data;
    if (!current) fail(422, "Üst kateqoriya aktiv deyil.");
  }
  return game;
}
export async function lookupPubg(value, customerId = null) {
  const id = playerId(value);
  if (!pubgLookupReady())
    fail(
      503,
      "Oyunçu adının yoxlanması hələ qoşulmayıb. ID sifarişə əlavə edilə bilər, amma təsdiqlənmiş sayılmır.",
    );
  let response, result;
  try {
    response = await fetch(
      "https://gate.volsever.com/proxy/api/game/pubg-mobile-global?id=" +
        encodeURIComponent(id),
      {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: {
          "X-API-Key": process.env.PUBG_LOOKUP_API_KEY,
          Accept: "application/json",
        },
      },
    );
  } catch {
    fail(
      502,
      "Oyunçu yoxlaması müvəqqəti işləmir. Bir az sonra yenidən yoxlayın.",
    );
  }
  if ([400, 404].includes(response.status))
    fail(422, "Bu ID-yə uyğun PUBG Mobile oyunçusu tapılmadı.");
  if (!response.ok)
    fail(
      502,
      "Oyunçu yoxlaması müvəqqəti işləmir. Bir az sonra yenidən yoxlayın.",
    );
  try {
    const text = await response.text();
    if (text.length > 32768) throw new Error("Invalid response");
    result = JSON.parse(text);
  } catch {
    fail(
      502,
      "Oyunçu yoxlamasından etibarlı cavab alınmadı. Yenidən yoxlayın.",
    );
  }
  if (
    result?.status !== true ||
    result.code !== 200 ||
    typeof result.data?.username !== "string" ||
    !result.data.username.trim() ||
    result.data.username.length > 128 ||
    String(result.data.user_id) !== id
  )
    fail(502, "Oyunçu adı təsdiqlənmədi. Yenidən yoxlayın.");
  const issued = Date.now(),
    name = result.data.username.trim().replace(/[\u0000-\u001f\u007f]/g, "");
  if (!name) fail(502, "Provayder oyunçu adını qaytarmadı.");
  const payload = Buffer.from(
    JSON.stringify({
      game: "pubg-mobile",
      playerId: id,
      nickname: name,
      customerId,
      issued,
      expires: issued + 10 * 60000,
      provider: "volsever",
    }),
  ).toString("base64url");
  return {
    playerId: id,
    nickname: name,
    verified: true,
    verificationToken: payload + "." + hmac("pubg-player:" + payload),
    expiresAt: new Date(issued + 10 * 60000).toISOString(),
  };
}
export function pubgAccount(input, customerId) {
  const id = playerId(input?.playerId);
  if (input?.verificationToken) {
    if (
      typeof input.verificationToken !== "string" ||
      input.verificationToken.length > 2048
    )
      fail(422, "Oyunçu ID-sini yenidən yoxlayın.");
    const [payload, signature, extra] = input.verificationToken.split(".");
    const expected = hmac("pubg-player:" + payload);
    if (
      extra ||
      !/^[a-f0-9]{64}$/.test(signature || "") ||
      !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    )
      fail(422, "Oyunçu ID-sini yenidən yoxlayın.");
    let data;
    try {
      data = JSON.parse(Buffer.from(payload, "base64url").toString());
    } catch {
      fail(422, "Oyunçu ID-sini yenidən yoxlayın.");
    }
    if (
      data.game !== "pubg-mobile" ||
      data.playerId !== id ||
      (data.customerId && data.customerId !== customerId) ||
      data.expires < Date.now() ||
      !Number.isFinite(data.expires)
    )
      fail(
        422,
        "ID yoxlamasının vaxtı bitib və ya ID dəyişib. Yenidən yoxlayın.",
      );
    return {
      game: "pubg-mobile",
      playerId: id,
      nickname: data.nickname,
      verified: true,
      verifiedAt: new Date(data.issued).toISOString(),
      provider: data.provider,
    };
  }
  if (pubgLookupReady())
    fail(422, "Sifarişdən əvvəl PUBG Mobile ID-sini yoxlayın.");
  return { game: "pubg-mobile", playerId: id, nickname: null, verified: false };
}
