import { randomInt } from "node:crypto";

const reserved = /admin|panel|dashboard|staff|login/;
const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";

export const validAdminHostname = (value) =>
  /^[a-z0-9]{48}\.digione\.az$/.test(value) && !reserved.test(value.split(".")[0]);

export function newAdminHostname(excluded = []) {
  let hostname;
  do {
    hostname = Array.from({ length: 48 }, () => alphabet[randomInt(alphabet.length)]).join("") + ".digione.az";
  } while (!validAdminHostname(hostname) || excluded.includes(hostname));
  return hostname;
}
