import { pool } from "./db.js";

export const bonusTerms = Object.freeze({
  version: "2026-12-11",
  title: "Bonus şərtləri",
  rules: [
    "Bonus xalları real pul deyil. Xalları nağdlaşdırmaq və şəxsi bank kartına və ya hesabına köçürmək mümkün deyil. Xallar yalnız DIGIONE-də məhsul alarkən endirim üçün istifadə olunur.",
    "Üçüncü tərəf tətbiqində göstərilən artıq bonus xalı həqiqi balansı əks etdirmir. Bonus balansına müdaxilə və ya saxtakarlıq təsdiqlənərsə, hesab bloklanır.",
    "Bonus balansları və bütün bonus əməliyyatları DIGIONE sistemi tərəfindən qeydə alınır.",
  ],
});

export async function bonusTermsFor(customerId, client = pool) {
  const acceptance = await client.query(
    "SELECT accepted_at FROM bonus_terms_acceptances WHERE customer_id=$1 AND version=$2",
    [customerId, bonusTerms.version],
  );
  return { ...bonusTerms, acceptedAt: acceptance.rows[0]?.accepted_at ?? null };
}
