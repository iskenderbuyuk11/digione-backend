# DIGIONE — mərhələ 2: Telegram və satış sistemləri

## Təhlükəsiz ilkin konfiqurasiya

Miqrasiya `038_commerce_extensions.sql` mövcud sifarişləri və şəxsi bonus balanslarını dəyişdirmir. Ailə bonusunun ilkin qazanc faizi 0%-dir; super admin əvvəlcə uyğun faizi və xərcləmə qaydasını seçməlidir. Telegram bölmələri standart olaraq deaktivdir. Hədiyyə yalnız avtomatik rəqəmsal kod çatdırılması olan məhsullar üçündür; abunəlik, oyun ID-si və manual çatdırılma ayrı sifarişdə qalır.

İki ayrı Telegram botunu BotFather vasitəsilə yaradın. Kataloq botunu yalnız nəzərdə tutulan kanala mesaj göndərmə icazəsi ilə əlavə edin. Sifariş botunu isə yalnız səlahiyyətli şəxslərin üzv olduğu **məxfi** admin qrupunda istifadə edin. Bot tokenini, qrupun rəqəmsal ID-sini və adminlərin Telegram ID-lərini serverdə saxlayın. Qrupdakı bütün üzvlər sifariş bildirişlərini görə biləcəyi üçün qrupun üzvlüyünü nəzarətdə saxlayın.

Backend `.env` faylında:

```dotenv
TELEGRAM_CATALOG_BOT_TOKEN=
TELEGRAM_CATALOG_CHAT_ID=
TELEGRAM_ADMIN_BOT_TOKEN=
TELEGRAM_ADMIN_CHAT_ID=
# Nümunə formatı, real Telegram ID və real admin UUID ilə əvəz edin:
TELEGRAM_ADMIN_USERS='{"123456789":"00000000-0000-0000-0000-000000000000"}'
```

Tokenlər heç vaxt frontendə, Git-ə və audit log-a yazılmamalıdır. İki bot üçün ayrı tokenlər istifadə edin. Admin bot serverdən `getUpdates` polling edir; eyni bot üçün webhook və ya paralel polling consumer işlətməyin. Backend serverini yenidən başladın, admin paneldə iki Telegram bölməsində əlaqəli hadisələri seçin və uyğun sistemi aktivləşdirin. Əmrlər ayrıca aktivləşdirilir.

## Admin bot əmrləri

- `/orders`: son sifarişlər.
- `/order DGN-123`: sifariş detalları.
- `/accept DGN-123`: ödənilmiş, hazırlana bilən sifarişi qəbul et.
- `/status DGN-123 preparing|delivering|completed|cancelled|failed [qeyd]`: mövcud sifariş status keçidlərinə uyğun dəyişiklik. Tamamlama üçün qeyd tələb olunur.

Botun ödəniş təsdiqləmə və geriödəmə əmri yoxdur. Telegram istifadəçisi ayrıca aktiv admin hesabına bağlanır və həmin rolun sifarişlərə oxuma/yeniləmə icazəsi yoxlanır. Əmrlərin qeydləri audit log-a daxil edilir; 15 dəqiqədən köhnə Telegram əmrləri emal edilmir.

## Növbə və sınaq

Backend worker təxminən hər 15 saniyədə kataloq vəziyyətini yoxlayır, sifariş bildirişlərini isə DB trigger-i sifarişlə eyni tranzaksiyada növbəyə qoyur. İlk kataloq skanında mövcud kataloq bazis kimi saxlanılır; köhnə məhsulların hamısı kanala göndərilmir. Çox sürətli stok və qiymət dəyişiklikləri bir skan daxilində birləşə bilər. Uğursuz açıq cavablar və ilkin bağlantı uğursuzluğu avtomatik retry olunur. Telegram mesajı qəbul edib cavabı itirdikdə təkrar mesaj riski olduğu üçün həmin göndəriş `uncertain` statusunda saxlanılır və avtomatik yenidən göndərilmir. Bu status üçün kanalı əl ilə yoxlayın. Bot API: https://core.telegram.org/bots/api

Real istehsal bazasında test, süni ödəniş və ya süni balans dəyişiklikləri aparılmamalıdır. Lokal test bazası adı `_test` ilə bitməli və yalnız localhost-da olmalıdır:

```sh
TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/digione_stage2_test node --test --test-concurrency=1 test/commerce-extensions.test.js
```

## Deployment

Backend və frontend ayrıca repo olduqları üçün hər ikisinin dəyişikliklərini birlikdə buraxın. Mövcud deploy prosedurunda əvvəlcə backup, sonra backend migration, backend restart, frontend build və private admin build tələb olunur. Mövcud Apache document root və fayl icazələrinə toxunmayın. Telegramı yalnız migration və funksional yoxlamadan sonra aktivləşdirin. 
