import { Router } from "express";
import { pool, transaction, fail } from "./db.js";
import { pubgAccount } from "./pubg.js";

import { gameNames, numericGame } from "./game-catalog.js";
export const games = Object.keys(gameNames);
export function gameFields(game, input) {
  if (!games.includes(game)) fail(422, "Dəstəklənməyən oyun.");
  const playerId =
    typeof input?.playerId === "string" ? input.playerId.trim() : "";
  const serverId =
    typeof input?.serverId === "string" ? input.serverId.trim() : "";
  if (!numericGame(game) && !/^[^\u0000-\u001f\u007f]{1,100}$/u.test(playerId)) fail(422,"Hesab identifikatoru 1–100 simvol olmalıdır.");
  if (numericGame(game) && !/^\d{5,20}$/.test(playerId))
    fail(422, "Oyunçu ID-si 5–20 rəqəm olmalıdır.");
  if (
    game === "mobile-legends" ? !/^\d{1,20}$/.test(serverId) : serverId !== ""
  )
    fail(422, "Server ID-si düzgün deyil.");
  return { game, playerId, serverId };
}
export function validateGameAccount(game, input, customerId) {
  return game === "pubg-mobile"
    ? pubgAccount(input, customerId)
    : { ...gameFields(game, input), verified: false };
}
// Hash only canonical player identifiers, never a short-lived verification token.
export const loginMethods = ["E-poçt", "İstifadəçi adı", "Google", "Apple", "Facebook", "Digər"];
export function loginDetails(details) {
  const method = details?.method;
  const identifier = typeof details?.identifier === "string" ? details.identifier.trim() : "";
  if (!loginMethods.includes(method) || !identifier || identifier.length > 254 ||
      /[\u0000-\u001f\u007f]/.test(identifier) ||
      (method === "E-poçt" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier)))
    fail(422, "Giriş üsulunu və düzgün e-poçt ünvanını və ya istifadəçi adını daxil edin.");
  return {method, identifier};
}
export function gameAccountFingerprint(input) {
  const map = input.gameAccounts;
  if (
    map !== undefined &&
    (!map ||
      typeof map !== "object" ||
      Array.isArray(map) ||
      Object.keys(map).some((game) => !games.includes(game)))
  )
    fail(422, "Oyun hesabı siyahısı düzgün deyil.");
  const other = Object.entries(map || {})
    .filter(([game]) => game !== "pubg-mobile")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([game, account]) => [
      game,
      gameFields(game, account).playerId,
      gameFields(game, account).serverId,
    ]);
  const playerId =
    map?.["pubg-mobile"]?.playerId || input.gameAccount?.playerId || "";
  const logins = Object.entries(input.loginAccounts || {}).sort(([a],[b]) => a.localeCompare(b))
    .map(([key, details]) => [key, loginDetails(details)]);
  return { playerId, ...(logins.length ? {loginAccounts:logins} : {}), ...(other.length ? { gameAccounts: other } : {}) };
}

export const gameProfiles = Router();
gameProfiles.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
const columns =
  'id,game,label,player_id AS "playerId",server_id AS "serverId",player_name AS "playerName",created_at,updated_at';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function profileInput(body) {
  if (
    !body ||
    Object.keys(body).some((key) => /password|token|secret/i.test(key))
  )
    fail(422, "Oyun hesabının şifrəsini və ya tokenini daxil etməyin.");
  const value = gameFields(body?.game, body);
  const label = typeof body?.label === "string" ? body.label.trim() : "";
  if (!label || label.length > 60 || /[\u0000-\u001f\u007f]/.test(label))
    fail(422, "Hesab adı 1–60 simvol olmalıdır.");
  const playerName = typeof body.playerName === "string" ? body.playerName.trim() : "";
  if (playerName.length > 80 || /[\u0000-\u001f\u007f]/.test(playerName))
    fail(422, "Oyunçu adı maksimum 80 simvol ola bilər.");
  return { ...value, label, playerName };
}
gameProfiles.get("/", async (req, res) => {
  const { rows } = await pool.query(
    `SELECT ${columns} FROM customer_game_accounts WHERE customer_id=$1 ORDER BY game,created_at,id`,
    [req.customer.id],
  );
  res.json({ rows });
});
gameProfiles.post("/", async (req, res) => {
  const p = profileInput(req.body);
  const row = await transaction(async (client) => {
    await client.query("SELECT id FROM customers WHERE id=$1 FOR UPDATE", [
      req.customer.id,
    ]);
    const count = await client.query(
      "SELECT count(*) FROM customer_game_accounts WHERE customer_id=$1",
      [req.customer.id],
    );
    if (Number(count.rows[0].count) >= 30)
      fail(422, "Maksimum 30 oyun hesabı saxlamaq olar.");
    return (
      await client.query(
        `INSERT INTO customer_game_accounts(customer_id,game,label,player_id,server_id,player_name) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING ${columns}`,
        [req.customer.id, p.game, p.label, p.playerId, p.serverId,p.playerName],
      )
    ).rows[0];
  });
  if (!row) fail(409, "Bu oyun hesabı artıq yadda saxlanılıb.");
  res.status(201).json(row);
});
gameProfiles.patch("/:id", async (req, res) => {
  if (!uuid.test(req.params.id)) fail(404, "Hesab tapılmadı.");
  const p = profileInput(req.body);
  try {
    const { rows } = await pool.query(
      `UPDATE customer_game_accounts SET game=$3,label=$4,player_id=$5,server_id=$6,
       player_name=coalesce($7,CASE WHEN game=$3 AND player_id=$5 AND server_id=$6 THEN player_name ELSE '' END),
       updated_at=now() WHERE id=$1 AND customer_id=$2 RETURNING ${columns}`,
      [req.params.id, req.customer.id, p.game, p.label, p.playerId, p.serverId,req.body.playerName === undefined ? null : p.playerName],
    );
    if (!rows[0]) fail(404, "Hesab tapılmadı.");
    res.json(rows[0]);
  } catch (error) {
    if (error.code === "23505")
      fail(409, "Bu oyun hesabı artıq yadda saxlanılıb.");
    throw error;
  }
});
gameProfiles.delete("/:id", async (req, res) => {
  if (!uuid.test(req.params.id)) fail(404, "Hesab tapılmadı.");
  const result = await pool.query(
    "DELETE FROM customer_game_accounts WHERE id=$1 AND customer_id=$2",
    [req.params.id, req.customer.id],
  );
  if (!result.rowCount) fail(404, "Hesab tapılmadı.");
  res.json({ ok: true });
});
