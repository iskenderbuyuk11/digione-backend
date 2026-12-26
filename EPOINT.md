# DIGIONE sifarişləri üçün Epoint

| Epoint panelindəki xana | Ünvan |
| --- | --- |
| Veb saytın ünvanı | `https://digione.az` |
| Uğurlu əməliyyat linki | `https://digione.az/checkout?epoint=success` |
| Uğursuz əməliyyat linki | `https://digione.az/checkout?epoint=error` |
| Nəticəni göndərmək üçün link | `https://api.digione.az/api/payments/epoint/result` |

## İş prinsipi

Server [ödəniş yaradanda](https://developer.epoint.az/az/checkout/request) hər iki qayıdış ünvanını eyni sifarişə bağlayır. Ünvan `/checkout?order=<sifarişin UUID-si>` formasındadır. Paneldəki ehtiyat ünvanlar yalnız həmin brauzer vərəqində, eyni müştəri üçün saxlanmış sifarişə qayıda bilir. Sifariş müəyyən edilmirsə, istifadəçiyə sifarişlər siyahısına keçid göstərilir.

Epoint [imzalı nəticəni](https://developer.epoint.az/az/callbacks) serverə POST sorğusu ilə göndərir. Səhifə nəticəni müştərinin hesabından yoxlayır. Bankın cavabı gecikirsə, səhifə statusu yeniləyir. Sifariş 30 dəqiqədən sonra ləğv edilə bilər. Bildiriş çatmadıqda ödənişi təkrarlamadan əvvəl Epoint kabinetində əməliyyatı yoxlayın.

## Serverdə aktivləşdirmə

1. Serverdə `APP_ORIGIN=https://digione.az` və `API_ORIGIN=https://api.digione.az` olmalıdır. Backend yenilənəndə `npm run migrate` ilə `049_epoint.sql` miqrasiyasını tətbiq edin. Yenilənmiş frontend fayllarını yerləşdirin.
2. Epoint panelində yuxarıdakı ünvanları qeyd edin. Yalnız backend mühitində `EPOINT_PUBLIC_KEY` və `EPOINT_PRIVATE_KEY` dəyərlərini qurun. Məxfi açarı brauzerə, repozitoriyaya və ya çata göndərməyin.
3. Sınaq mühitində `EPOINT_ENABLED=true` təyin edib backend xidmətini yenidən başladın. Epoint-in sınaq hesabı ilə uğurlu və uğursuz nəticələri yoxlayın. Sınaq üçün ayrıca domenlər işlədilirsə, panel və server ünvanlarını həmin domenlərə uyğunlaşdırın.
4. Canlı mühitdə aktivləşdirməzdən əvvəl bankdan qayıdışı, bildirişin serverə çatmasını və sifarişin bir dəfə icra edilməsini yoxlayın. Yeni Epoint ödənişlərini dayandırmaq üçün `EPOINT_ENABLED=false` təyin edib xidməti yenidən başladın. Başlanmış əməliyyatların nəticələri gələnədək açarları saxlayın.

Bu dəyişiklik səbətdəki sifarişlərə aiddir. DIGIONE balansının artırılması və abunəlik yenilənməsi əvvəlki qaydada işləyir.

## Apple Pay və Google Pay ilə səbət ödənişi

1. Epoint dəstəyindən hər iki üsulu tacir hesabınızda aktivləşdirməyi və Apple Pay üçün `digione.az` domeninin doğrulama təlimatını istəyin. [Apple Pay tələbləri](https://developer.epoint.az/az/token-payment/apple-pay) · [Google Pay tələbləri](https://developer.epoint.az/az/token-payment/google-pay)
2. Backend və frontend yeniləmələrini yerləşdirin, backend qovluğunda `npm run migrate` işlədin. `061_epoint_widget.sql` widget əməliyyatının identifikatorunu imzalı nəticə gələndə saxlamağa imkan verir.
3. Tacir hesabı və domen hazır olanda backend mühitində `EPOINT_ENABLED=true` və `EPOINT_WIDGET_ENABLED=true` təyin edib xidməti yenidən başladın. Widget mövcud Epoint açarlarını, nəticə ünvanını və kartla ödəniş üçün hesablanan yekun məbləği istifadə edir.
4. Uyğun cihazlarda səbətdə **Apple Pay / Google Pay** seçərək hər iki cüzdanı ayrı-ayrılıqda sınayın. Bank təsdiqindən sonra sifariş statusunu, Epoint kabinetindəki məbləği və çatdırılmanı müqayisə edin. [Widget sənədi](https://developer.epoint.az/az/token-payment/widget)
