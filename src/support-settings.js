import { pool, fail } from "./db.js";
export const supportDefaults = {
  enabled: true,
  aiEnabled: true,
  operatorsEnabled: true,
  welcome:
    "Salam! Digione dəstəyinə xoş gəldiniz. Sizə necə kömək edə bilərik?",
  offlineMessage:
    "Hazırda boş operator yoxdur. Müraciətiniz növbədə saxlanılır.",
  hoursEnabled: false,
  opensAt: "09:00",
  closesAt: "21:00",
};
export async function supportSettings(client = pool, now = new Date()) {
  const row = (
    await client.query(
      "SELECT data FROM entities WHERE collection='live-support' AND id='main' AND deleted_at IS NULL",
    )
  ).rows[0];
  const value = { ...supportDefaults, ...row?.data };
  value.welcome ||= supportDefaults.welcome;
  value.offlineMessage ||= supportDefaults.offlineMessage;
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Baku",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);
  value.withinHours =
    !value.hoursEnabled ||
    value.opensAt === value.closesAt ||
    (value.opensAt < value.closesAt
      ? time >= value.opensAt && time < value.closesAt
      : time >= value.opensAt || time < value.closesAt);
  return value;
}
export async function requireSupport(
  client = pool,
  { operator = false, ai = false } = {},
) {
  const value = await supportSettings(client);
  if (!value.enabled) fail(503, "Canlı dəstək hazırda deaktivdir.");
  if (operator && (!value.operatorsEnabled || !value.withinHours))
    fail(503, value.offlineMessage);
  if (ai && !value.aiEnabled) fail(503, "AI dəstəyi deaktivdir.");
  return value;
}
