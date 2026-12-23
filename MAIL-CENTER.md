# DIGIONE • Mail mərkəzi və elektron alış-veriş qəbzi

23 dekabr 2026 • Yerli implementasiya və sınaq hesabatı

## Nəticə

Mail mərkəzi mövcud Express tətbiqinə, PostgreSQL bazasına, administrator icazələrinə və müştəri hesabına qoşulub. `frontend` və `digione-frontend` qovluqlarında eyni funksional dəyişikliklər var. Layihənin standart yığımı `frontend` qovluğundan istifadə edir.

Yerli `digione` bazasında son miqrasiya 029 idi. Sifariş cədvəli boş idi. `npm run backup` ilə `backend/backups/digione-2026-12-23T13-36-04-508Z.dump` yaradıldı. Layihənin gözləyən miqrasiyaları, o cümlədən `045_mail_center.sql` tətbiq edildi. İkinci işəsalma dəyişiklik etmədən tamamlandı. Doqquz standart şablon yaradıldı. Əvvəlki üç göndəriş tarixçədə saxlanıldı və yeni növbəyə salınmadı.

Canlı server, canlı baza, DNS və poçt provayderinin parametrləri dəyişdirilməyib. Real ünvana məktub göndərilməyib.

## Avtomatik məktublar

| Hadisə | Mənbə | Nə göndərilir |
| --- | --- | --- |
| Balansa əlavə | `customer_wallet_ledger` üzrə müsbət dəyişiklik | Məbləğ və əməliyyatdan sonrakı balans |
| Balansdan çıxarış | Həmin cədvəldə mənfi dəyişiklik | Çıxılan məbləğ və yeni balans |
| Uğurlu ödəniş | `orders.payment_status` sahəsinin `paid` olması | Məhsul sətirləri, ödəniş məlumatları və PDF qəbz |
| Sifarişin qəbulu | Yeni `orders` qeydi | Sifariş nömrəsi, məhsul, məbləğ, izləmə |
| Hazırlıq | `preparing` statusuna keçid | Hazırlıq mərhələsi və sifariş keçidi |
| Təhvil | `completed` statusuna keçid | Məhsul və sifarişə baxış |
| Ləğv | `cancelled` statusuna keçid | Ləğv məlumatı və dəstək |
| Geri ödəniş | `refunded` statusuna keçid | Məbləğ və sifariş |
| Mükafat | Müsbət şəxsi bonus, qazanılmış ailə bonusu və ya xalsız çarx mükafatı | Qazanılmış xal və ya mükafatın adı |

Balansla alışda balans çıxarışı və ödəniş qəbzi iki fərqli hadisədir. Ləğv zamanı istifadə olunmuş bonusun bərpası yeni mükafat kimi göstərilmir. Çarx xal verdikdə avtomatik məktub yalnız bonus qeydindən yaranır. Real prosesdə olmayan status mərhələsi süni yaradılmır.

Sandbox ödənişləri, hesaba bağlı demo sifarişləri, test ödəniş üsulları və nümunə məhsullar üçün TEST işarəsi mövcuddur. Anonim demo sifarişində alıcı hesabı olmadıqda məktub yaradılmır.

## Qəbz

Ödəniş məktubu həm HTML qəbzi, həm yüklənə bilən PDF-i daşıyır. Müştəri ödəniş səhifəsində və profilin sifariş detalları pəncərəsində **Elektron qəbz · PDF** düyməsindən istifadə edə bilər. `GET /api/customer/orders/:id/receipt.pdf` yalnız həmin sifarişin sahibinə və yalnız ödənilmiş və ya geri qaytarılmış sifarişə açıqdır. Köhnə HTML xülasə də işləyir.

Qəbzdə məhsul və variant, say, vahid qiymət, sətir cəmi, endirim, istifadə olunan xal və qarşılığı, qazanılan bonus, cashback, ailə bonusu olduqda onun məbləği, yekun, üsul, Bakı vaxtı, status və təsdiqlənmiş satıcı məlumatları göstərilir. Məhsul kodları, oyun hesabı məlumatları, şəxsi qeydlər, maya dəyəri və ödəniş açarları məktuba daxil edilmir. Mövcud layihədə ayrıca fiskal xidmət tapılmadı. PDF və məktubda fiskal çeki əvəz etmədiyi göstərilir.

Mövcud hesablamada bonus çatdırılma zamanı verilir. Məktub hazırlanarkən yalnız artıq hesaba yazılmış xal göstərilir. Daha sonra qazanılmış bonus üçün ayrıca məktub gəlir. Hesabdan təkrar yüklənən PDF həmin andakı məlumatları oxuyur. Ümumi bonus hesabı dəyişməyib. Yeni `cashback_points` sahəsi baza faizi üzrə cashback-i ayrıca saxlayır. Marja limiti tətbiq olunarsa cashback ümumi verilmiş bonusdan çox ola bilməz və bölgüdə əvvəlcə cashback nəzərə alınır. Köhnə qeydlərdə məlum olmayan bölgü ayrıca qeyd edilir.

Şablonlar qara, sarı və ağ rəngli cədvəl düzülüşündən, birbaşa elementlərə verilmiş üslublardan, mobil və tünd rejim qaydalarından istifadə edir. GIF-in ilk kadrı tam ikondur. Loqo və yerli məhsul miniatürləri MIME vasitəsilə məktuba daxil edilir. Kənar HTTPS şəkillərinin görünməsi alıcının uzaq şəkillərə icazəsindən asılıdır. Məktubda JavaScript yoxdur.

## Admin panel

Menyu **İstifadəçilər və Dəstək → Mail mərkəzi** altındadır. Ayrı admin saytında səhifə `/mail`, yerli tətbiqdə `/admin/mail` ünvanındadır.

| İcazə | Əhatə |
| --- | --- |
| `mail.read` | Panel, tarixçə, statistika, şablon və önizləmə |
| `mail.create` | Alıcı axtarışı, əlavələr, qaralama, test, göndərmə və təkrar göndərmə |
| `mail.publish` | Birdən çox alıcıya göndəriş üçün əlavə icazə |
| `mail.update` | Şablon və parametrlərin idarəsi, SMTP və DNS yoxlaması |
| `orders.read` | Xidmət məktubuna konkret müştərinin sifarişini bağlamaq üçün əlavə icazə |

Super Admin bütün imkanlara malikdir. Digər rollara yalnız tapşırıqlarına uyğun icazələri verin. Mövcud sessiya, MFA və CSRF nəzarəti saxlanılıb. Auditdə baxışlar, axtarışlar, önizləmə və dəyişikliklər qeydə alınır. Mətn, əlavələrin məzmunu və SMTP şifrəsi audit detallarına yazılmır.

- **Yeni mail** bölməsində ünvan, istifadəçi ID-si, seçilmiş hesablar, bütün müştərilər, təsdiqlənmiş e-poçt, ödənişi qüvvədə olan məhsul alıcıları, aktiv və qeyri-aktiv hesablar və loyallıq səviyyəsi seçilə bilər. Aktivlik üçün mövcud `customers.active` sahəsi, loyallıq üçün tamamlanmış və ödənilmiş sifarişlər və cari hədlər istifadə edilir.
- Vizual və sadə mətn rejimi, keçid, düymə, bir şəkil və bir fayl, vaxt seçimi, şəxsi qaralamalar, test, desktop və mobil önizləmə mövcuddur. Hər əlavə maksimum 5 MB-dır. PDF, UTF-8 TXT, PNG, JPEG, WebP və GIF qəbul edilir. Yüklənən şəkillər JPEG-ə çevrilir. Şablonların öz animasiyaları ayrıca yaradılır.
- **Mail şablonları** bölməsində avtomatik şablonların mövzu və məzmunu dəyişdirilir, deaktiv edilir və yeni manual şablonlar yaradılır. Dəyişənlər `{{customer_name}}`, `{{customer_id}}`, `{{order_id}}`, `{{product_name}}`, `{{payment_amount}}`, `{{payment_method}}`, `{{balance}}`, `{{cashback}}`, `{{bonus}}`, `{{order_status}}`, `{{order_url}}`. Fərdi xidmət məktubunda sifariş nömrəsi daxil edilərsə server onun alıcıya məxsusluğunu yoxlayır.
- **Göndərilən maillər** bölməsində axtarış, səhifələmə, alıcı, ID, mövzu, göndərən, vaxt, sifariş, status, cəhd, xəta və yenidən göndərmə var. Köhnə təhlükəsizlik məktubları tarixçədə görünür. Birdəfəlik keçidləri təkrar istifadə etməmək üçün köhnə axından gələn məktubların paneldən yenidən göndərilməsi bağlıdır.
- **Mail statistikası** ümumi, gündəlik, həftəlik, aylıq və kampaniya nəticələrini Bakı vaxtı ilə göstərir. SMTP qəbulunu “Göndərildi” kimi göstərir. Çatdırılma və açılma göstəriciləri provayderdən gəlmədiyi üçün API `null` qaytarır.
- **Mail parametrləri** avtomatik bildirişlər, kampaniyalar, göndərən adı və ünvanı, Reply-to, limitlər, test göndərişi, SMTP və DNS yoxlamasını əhatə edir. Bu parametrlər yeni Mail mərkəzinin məktublarına aiddir. Mövcud abunə təsdiqi, hesab təhlükəsizliyi, yayımçı və hüquqi bildirişlərin göndəriş müqavilələri qorunub.

## Növbə və təhlükəsizlik

Hadisə PostgreSQL tranzaksiyasında `email_outbox` cədvəlinə yazılır. Tranzaksiya geri alınanda bildiriş də silinir. Növbəyə yazılma xətası mənbə əməliyyatını saxlamadan PostgreSQL xəbərdarlığı yaradır. Belə bir xəta üçün server jurnalına nəzarət lazımdır. SMTP sorğusu satış tranzaksiyasından kənarda işləyir.

İşçi hər 5 saniyədən bir növbəni yoxlayır. Hər dövrdə 25-ə qədər qeyd emal edir. Eyni hadisə açarı üçün yalnız bir qeyd yaradılır. Paralel işçilər `SKIP LOCKED` və müddətli rezervasiya istifadə edir. Tərk edilmiş rezervasiya 5 dəqiqədən sonra bərpa olunur. Müvəqqəti xətada ilk cəhd daxil olmaqla maksimum 5 cəhd var. Fasilələr 1, 2, 4 və 8 dəqiqədir. Başlanğıc limitləri dəqiqədə 30 və son 24 saatda 1 000 cəhddir. Növbə eyni məktubun təkrar cəhdlərində sabit Message-ID istifadə edir. SMTP qəbulundan dərhal sonra proses dayanarsa provayder səviyyəsində mütləq tək çatdırılma zəmanəti yoxdur.

Kampaniya üçün qeydiyyat və profil razılıqları, təsdiqlənmiş abunəlik və son imtina nəzərə alınır. Razılıq məktub göndərilərkən yenidən yoxlanılır. Təsdiq alıcı siyahısına, məzmuna, vaxta və administratora bağlıdır, 5 dəqiqə qüvvədə qalır. İmzalı abunəlikdən çıxma səhifəsi GET sorğusunda təsdiq forması göstərir. POST sorğusu imtinanı qeydə alır. Kampaniyalarda List-Unsubscribe və List-Unsubscribe-Post başlıqları var. Xidmət məktubları ayrıca idarə edilir.

## Yoxlama nəticələri

| Yoxlama | Nəticə |
| --- | --- |
| `npm test` və Chromium sınaqları | 230 test keçdi, 0 xəta, 0 buraxılmış |
| Son audit düzəlişindən sonra Mail mərkəzi və profil sınaqları | 10 test keçdi |
| `npm run build:admin` və `npm run build:frontend` | Hər ikisi uğurludur |
| Miqrasiyanın təkrar işəsalınması | Uğurludur |
| Admin panelinin 5 bölməsi | Chromium-da 320, 390 və 1440 px enlərdə səhifədən üfüqi daşma yoxdur |
| Ödəniş məktubu | 320, 390 və 700 px, açıq və tünd rejim, bütün nümunə şəkilləri yükləndi |
| PDF və MIME | PDF Poppler ilə render edildi, Azərbaycan hərfləri və məhsul şəkli yoxlandı. MIME daxilində PDF, GIF, məhsul, mətn və HTML təsdiqləndi |
| SMTP | Yerli konfiqurasiya ilə bağlantı və autentifikasiya uğurludur. Məktub ötürülməyib |

İlkin sınaqda profilin ailə və hədiyyə bölmələrinə aid test köhnə CSS faylını oxuyurdu. Test hazırkı `profile-sections.css` faylına və konteyner qaydalarına uyğunlaşdırıldı. Mobil sınaq bir sütuna keçidi ayrıca təsdiqləyir. Mağazanın profil CSS-i dəyişdirilmədi.

Yeni sınaqlar hadisələrin təkrarlanmamasını, tranzaksiyanın geri alınmasını, sıradan çıxmış şablon cədvəli zamanı bonus əməliyyatını, iki paralel işçini, PDF sahibliyini, yanlış müştəriyə sifariş bağlanmasının bloklanmasını, planlaşdırmanı, imzalı təsdiqi, vaxtında geri götürülən razılığı, audit və rol nəzarətini, TEST işarələrini, limitləri və cəhdləri yoxlayır. Real Gmail, Outlook və Apple Mail poçt qutularında görünüş və çatdırılma yoxlanmayıb.

## DNS və yayıma hazırlıq

Yerli SMTP göndərəninin domeni `gmail.com`-dur. SPF və DMARC qeydləri tapıldı. Bu hesab üçün DKIM selektoru konfiqurasiyada göstərilməyib. `digione.az` üçün ayrıca DNS yoxlamasında SPF və `spacemail._domainkey.digione.az` DKIM açarı tapıldı. `_dmarc.digione.az` TXT sorğusu məlumat qaytarmadı. Qeydin mövcudluğu konkret məktubun imzalanmasını və ya qəbulunu sübut etmir.

Canlı mühitdə göndərən ünvanını provayderdə icazə verilmiş ünvanla uyğunlaşdırın. Serverdə `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` və lazım gəldikdə `SMTP_DKIM_SELECTOR` istifadə edilir. `APP_ORIGIN` və `API_ORIGIN` mağaza və API-nin ictimai HTTPS ünvanlarına uyğun olmalıdır. Şifrələri frontend fayllarına əlavə etməyin.

Yayım zamanı backend qovluğundan ehtiyat nüsxə yaradın, miqrasiyaları tətbiq edin, admin və mağaza yığımlarını yayımlayın və Node.js xidmətini yenidən başladın. İstehsal mühitində ayrıca admin qovluğu, mağazanın `assets/brands` və `assets/fonts` faylları əlçatan olmalıdır. Mail parametrlərində bağlantını və təşkilata məxsus test ünvanında nəticəni yoxlayın. Domenin DMARC siyasətini domen sahibi və poçt provayderi ilə uyğunlaşdırın.

## Əsas fayllar

- `migrations/045_mail_center.sql` şablonlar, parametrlər, kampaniyalar, əlavələr, növbə və hadisələr
- `src/mail-admin.js` admin API-si, auditoriya və təsdiq
- `src/mail-worker.js` SMTP, DNS, növbə və abunəlikdən çıxma
- `src/mail-render.js` məktub dizaynı, məzmunun təmizlənməsi, GIF və MIME
- `src/mail-receipt.js` məhdud məlumat seçimi və PDF
- `src/commerce.js` cashback bölgüsünün saxlanması
- `src/storefront.js` PDF marşrutu
- `test/mail-center.test.js` inteqrasiya sınaqları
- `../frontend/admin/assets/mail-center.js` və `mail-center.css` idarəetmə paneli
- `../frontend/assets/js/order-tools.js` müştərinin yükləmə düyməsi
