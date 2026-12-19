# DigiOne — referal və e-mail təsdiqləmə auditi

## Əsas düzəlişlər

- Köhnə sistem ödənişli sifarişi referal təsdiqi kimi qəbul edirdi. Bu keçid bağlandı: yeni mükafat üçün dəvət olunan aktiv hesabın cari e-maili təsdiqlənməlidir.
- E-mail təsdiqi ayrıca hesab statusudur. Google ilə qeydiyyatda etibarlı Google identifikasiyasının təsdiqlədiyi e-mail qəbul edilir; köhnə Google hesabında yalnız yeni Google təsdiqi cari ünvanla eyni olduqda status yenilənir.
- Profilim-dən göndərilən məktub 24 saatlıq, birdəfəlik, cari ünvanla əlaqəli token daşıyır. Token bazada yalnız hash şəklində saxlanılır; SMTP outbox-da gizli link saxlanmır. Yenidən göndərmə köhnə tokeni əvəz edir. E-mail dəyişikliyi təsdiqi və tokeni sıfırlayır.
- Göndərmələrə 60 saniyə fasilə, bir hesab üçün saatda 5 cəhd və ayrıca IP limiti tətbiq olunur. SMTP xətası uğurlu göndəriş kimi göstərilmir.
- Referal kodu e-mail qeydiyyatı, səhifə yeniləməsi və eyni brauzer tabındakı OAuth yönləndirməsində qorunur. Etibarsız və deaktiv kod qeydiyyatda açıq xəta qaytarır; istifadəçi kodu silib normal qeydiyyatdan keçə bilər.
- Referal əlaqəsi yalnız yeni hesab yaradılan tranzaksiyada yazılır. Mövcud e-mailin böyük/kiçik hərf fərqi ilə yeni hesab açılması app səviyyəsində eyni advisory lock altında yoxlanır.
- Mükafatlar mövcud admin tərifləri, hədəfləri və limitlərinə görə işçi prosesdə verilir. İşçi normal rejimdə 30 saniyədə bir başlayır; queue yüklənəndə daha uzun çəkə bilər. Bu repo-da xüsusi referal mükafatı yalnız dəvət edənə nəzərdə tutulub. Adi qeydiyyat bonusu ayrıca mövcud biznes qaydasıdır və dəyişdirilməyib.
- Tranzaksiya, stabil hesab kilidləmə sırası, unikal claim və ledger source_key eyni əməliyyatı təkrar kreditləşdirmir. Təsdiq statusu kiliddən sonra təkrar oxunur.
- Dəvət tarixçəsi cari e-mail təsdiqini, tamamlanmış və gözləyən dəvətləri, qazanılmış xalları və qayda üzrə gözləmə səbəblərini göstərir. Başqa istifadəçinin e-maili, telefonu və hesab ID-si müştəri cavabına daxil edilmir; ad maskalanır.

## Miqrasiya 035 və köhnə məlumatların qorunması

Miqrasiya istifadəçi, dəvət, bonus ledger və claim tarixçəsini silmir və xal məbləğlərini dəyişmir.

- customers.email_verified_at əlavə olunur. Köhnə referal verified_at dəyəri əsl e-mail təsdiqi üçün kifayət sayılmır.
- E-mail tokeni və göndəriş tarixçəsi üçün yeni cədvəllər, indekslər və e-mail dəyişməsi trigger-i əlavə olunur.
- reward_claims.legacy_review_reason yalnız miqrasiya anında mövcud biznes qaydaları ilə uyğunsuz olan aktiv tarixi referal claim-lərini işarələyir. Bu claim-lərə avtomatik çıxılma tətbiq olunmur. Miqrasiya anında uyğun olan claim-lər üçün sonrakı real refund/bloklama qaydası əvvəlki kimi işləyir.
- Tamamlanmış sifariş və təsdiqli rəy birbaşa INSERT edildikdə də mükafat queue-su yenilənir.
- Köhnə, e-mailə bağlı olmayan təsdiq linkləri istifadə edilmir; istifadəçi Profilim-dən yeni link tələb etməlidir.

## Yerli baza üzrə faktiki audit

Yerli konfiqurasiyada göstərilən digione bazasına yalnız oxuma rejimində qoşulundu. reward_referrals, reward_claims, reward_invite_codes və reward_definitions cədvəlləri yoxdur. Buna görə həmin bazada faktiki köhnə referal mükafatlarının sayını və balans uyğunsuzluqlarını müəyyən etmək mümkün deyil. Bu, referal məlumatlarının sıfır olduğunu sübut etmir. Canlı hosting bazasına qoşulunmayıb və yerli əsas bazada miqrasiya işlədilməyib.

Audit skripti mövcud cədvəlləri yoxlayır, köhnə e-mail sübutu olmayan claim-ləri, əlaqə/ledger/geri-alma uyğunsuzluqlarını, gec bağlanmış referalları və normalizasiya olunmuş e-mail təkrarlarını sayır. Ətraflı rejim daxili claim ID-lərini və səbəblərini çıxarır, e-mail və telefon göstərmir. Sübutun olmaması avtomatik olaraq saxtakarlıq sayılmır.

    npm --prefix backend run audit:referrals
    npm --prefix backend run audit:referrals -- --details

Hər iki əmr yalnız oxuyur. Ətraflı hesabat daxili istifadə üçündür.

## Təhlükəsiz yerləşdirmə planı

1. Düzgün hosting verilənlər bazasını və onun mövcud miqrasiya versiyasını təsdiqləyin. Köhnə reward sxemi mövcuddursa, yuxarıdakı audit əmri ilə ilkin hesabat çıxarın.
2. Backend-in mövcud backup mexanizmi ilə verilənlər bazasının ehtiyat nüsxəsini yaradın və bərpa edilə bildiyini yoxlayın.
3. Köhnə backend və reward worker proseslərini dayandırın. Köhnə worker-lə yeni kod eyni vaxtda mükafat hesablamamalıdır.
4. Düzgün DATABASE_URL konfiqurasiyası ilə bütün gözləyən miqrasiyaları tətbiq edin:

       npm --prefix backend run migrate

5. Yeni backend və frontend release-i birlikdə yerləşdirin; mövcud SMTP_HOST, SMTP_PORT, SMTP_FROM və tələb olunarsa SMTP_USER, SMTP_PASS parametrlərinin işlək olduğunu yoxlayın. APP_ORIGIN canlı saytın təhlükəsiz HTTPS ünvanı olmalıdır.
6. Test hesabı ilə yeni dəvət qeydiyyatı, məktub qəbulu, təsdiq, reward queue və bonus tarixçəsini yoxlayın. Köhnə linkin rədd edildiyini yoxlayın.
7. Audit-i təkrar icra edin. Uyğunsuz tarixi claim-lər üçün əvvəlcə sifariş/rəy/e-mail sübutunu və faktiki ledger əməliyyatını yoxlayın. Lazım olan düzəlişin məbləği və səbəbi ayrıca təsdiqləndikdən sonra mövcud admin bonus düzəlişi mexanizmi ilə audit olunan əməliyyat hazırlayın. İstifadəçi balansını birbaşa dəyişmək, claim silmək və ya tarixi mükafatı avtomatik təkrar vermək olmaz.

## Testlər

- Ayrı PostgreSQL test bazasında tam backend paketi: 171/171, 0 uğursuz.
- Yeni testlər: e-mail olmadan referal kreditinin qarşısı; köhnə purchase-bypass timestamp-i; SMTP stub vasitəsilə məktub və outbox məxfiliyi; paralel təsdiq/worker; etibarsız və vaxtı bitmiş link; e-mail dəyişikliyi və göndəriş limiti; öz kodu və mövcud hesab; Google OAuth state; admin limit/məbləğ dəyişiklikləri; tarixi balansın miqrasiya zamanı saxlanması; frontend sessionStorage və yönləndirmə.
- Frontend production build uğurludur.
- Real hosting-də SMTP çatdırılması, canlı OAuth və vizual brauzer yoxlaması bu lokal test paketinin hüdudlarından kənardadır. SMTP və Google testlərdə kontrollu test əvəzediciləri ilə yoxlanılıb.
