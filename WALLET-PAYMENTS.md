# DIGIONE real pul balansı

Bu, LIVE sifariş sisteminin `wallet` ödəniş üsuludur. Əvvəlki `customer_wallet_ledger` saxlanılır və 041 migration-u əməliyyat növü, əvvəlki/yeni balans, sifariş, admin və daxili səbəb məlumatlarını əlavə edir. Əvvəlki məbləğlər dəyişmir. 039/040 əvvəlki Sandbox rollout-u ilə əlaqəli ola bildiyi üçün yeni migration nömrəsi 041-dir.

## İdarəetmə

- Admin → Müştərilər → Balansı redaktə et. `customers:update` və `payments:update` səlahiyyətlərinin hər ikisi tələb olunur. Balansın əvvəlki dəyəri, məbləğ, səbəb və əməliyyat açarı yoxlanılır. Admin tərəfindən əlavə olunan vəsait `payments` cədvəlinə gəlir kimi daxil edilmir.
- Checkout → DIGIONE balansı ilə ödə. Server cari səbəti və endirimləri hesablayır; yeni sifariş, stok rezervasiyası, balans çıxarışı və təsdiq eyni transaction-da baş verir. Avtomatik çatdırılma mövcud `fulfill()` və retry worker vasitəsilə həyata keçirilir.
- Admin → Sifariş → Balansa geri qaytar. Yalnız ödənilmiş sifariş üçün tam geri ödəniş, bir dəfə. Bank əməliyyatı aparılmır. Çatdırılmış kodlar yenidən stoka qaytarılmır. Əvvəlki bonus, abunəlik, ailə bonusu və hədiyyə geri ödəniş qaydaları işləyir.
- Müştəri → Balans: şəxsi tarixçə. Daxili admin səbəbi və administrator məlumatı yalnız səlahiyyətli adminə görünür. Telegram sifariş botunun `statusChange` ayarı aktivdirsə admin balans dəyişiklikləri mövcud outbox ilə göndərilir. Wallet sifarişləri də adi status bildirişləri yaradır.
- Bu buraxılış xarici onlayn balans artırma provayderi və ya bank pul çıxarışı əlavə etmir. Mövcud texniki rejim real sifarişlərin yaradılmasını əvvəlki kimi bloklayır.

## API

- `POST /api/admin/customers/:id/wallet` — `{action: "add"|"subtract"|"set", amountCents, expectedBalanceCents, reason, requestId}`. Məbləğlər tam qəpiklə, requestId UUID. Təkrar sorğu eyni əməliyyatı qaytarır. Cari balans dəyişərsə 409.
- `GET /api/admin/customers/:id` — balans, icazə varsa daxili ledger. `GET /api/admin/customers` — ayrı wallet və bonus balansı.
- `POST /api/customer/checkout/quote` — `walletBalanceCents`, `paymentMethods` siyahısında `id: "wallet"` üçün `available`, `shortfallCents`.
- `POST /api/customer/orders` — `paymentMethod: "wallet"`, `expectedTotalCents`, adi idempotency key. Abunəlik yeniləməsi də wallet seçə bilir.
- `GET /api/customer/summary` — yalnız öz wallet ledger-i; `GET /api/customer/orders` və sifariş/qəbz məlumatında ödəniş üsulu. `POST /api/admin/payments/refund` — əvvəlki endpoint wallet ödənişini balansa qaytarır.

## Deploy

Hər iki repository commit/push edildikdən sonra əvvəlki LIVE deploy qaydasından istifadə edin. Ayrı test servisi yaratmayın. Əsas `/srv/digione/backend` qovluğunda real DB-nin ehtiyat nüsxəsini çıxarın (`npm run backup`), hər iki Git repository-nin yalnız izlənən fayllarını deploy edin, `npm ci`, `npm run migrate`, `npm run build:admin` və `systemctl restart digione-api` icra edin. `.env`, verilənlər bazası, real inventar və upload qovluqlarını əvəz etməyin. Nginx və DNS dəyişikliyi lazım deyil. Migration-u LIVE-də yalnız bu kod buraxılışı ilə birlikdə tətbiq edin.

## Test

`node --test backend/test/wallet-unit.test.js` yalnız unit/struktur yoxlamasıdır. `wallet-integration.test.js` yalnız `TEST_DATABASE_URL` ilə lokal `*_test` database-də işləyir və həmin test sxemini sıfırlayır. Real müştəri bazasını heç vaxt ötürməyin. Testdə ayrıca müştərilər, sintetik inventar və admin rolları istifadə edilir; real Telegram göndərişi yoxdur.
