# DIGIONE — əsas domendə Developer Test

Bu rejim əvvəlki izolə edilmiş Sandbox database və servisindən istifadə edir. İstifadəçinin ayrıca sandbox.digione.az açmasına ehtiyac qalmır. LIVE admin paneli və Telegram botu öz yerlərində qalır. Ödəniş provayderi nəticəni imzalanmış event ilə `commerce.confirmPayment`, `commerce.fulfill` və digər ortaq servislərə ötürür. Sifariş və balanslar test DB-də qalır; yalnız işarələnmiş test sifariş bildirişləri mövcud **admin sifariş botuna** körpü vasitəsilə ötürülür.

## 1. Bir dəfə serverdə

Əvvəlcə hər iki repo üzrə yeni versiyanı LIVE və mövcud `/srv/digione-sandbox` checkout-larına deploy et. Mövcud LIVE buraxılış qaydalarını saxla. Hər iki DB üçün `040_sandbox_telegram_bridge.sql` migration-u tətbiq et. LIVE və test DB-nin ayrılığı əvvəlki kimi məcburidir. Sandbox servisinin portu 4174, database portu isə serverdə əvvəlcədən seçilmiş 55433 olaraq qalır.

`openssl rand -hex 32` ilə yeni ortaq **proxy/bridge açarı** yarat; bunu heç yerdə paylaşma. LIVE backend `.env`-də:

```dotenv
SANDBOX_OVERLAY_SHARED_KEY=<new 64-character secret>
SANDBOX_BRIDGE_PORT=4174
```

Mövcud `/srv/digione-sandbox/backend/.env.sandbox` faylında **digər sirləri dəyişmədən** bu parametrləri yenilə:

```dotenv
SANDBOX_DEVELOPER_OVERLAY=true
SANDBOX_OVERLAY_SHARED_KEY=<same new secret>
APP_ORIGIN=https://digione.az
API_ORIGIN=https://digione.az
SUPPORT_ORIGIN=https://digione.az
STREAMER_ORIGIN=https://digione.az
ADMIN_HOSTNAME=
TRUST_PROXY=127.0.0.1
```

LIVE `.env` faylını test qovluğuna KOPYALAMA. Sandbox DB, inventar açarı, giriş açarı və sessiya sirləri fərqli qalmalıdır. `SANDBOX_ACCESS_SECRET` test mühitinin bir dəfəlik brauzer girişində istifadə etdiyi ayrıca şifrədir; LIVE administrator şifrəsi deyil. Test rejimini əsas domendə işə salmaq üçün Nginx növbəti addımda uyğunlaşdırılmalıdır.

Miqrasiyalar (yalnız repo versiyaları və DB ünvanları yoxlanandan sonra):

```bash
cd /srv/digione/backend
sudo -u digione -H npm run migrate
cd /srv/digione-sandbox/backend
sudo -u digione-sandbox -H npm ci
sudo -u digione-sandbox -H npm run sandbox:init
```

Test kataloquna məhsul təsvirləri, qiymətlər, promokodlar, bonus/loyallıq və reward qaydaları götürülür. Real kodlar, müştərilər və stok sayı götürülmür. Yeni məhsullara 20 sintetik stok vahidi yaradılır; əvvəlki test stoku qorunur. Gateway avtomatik aktivləşdirilir. Bu komandanı istəyə görə kataloq dəyişdikdə yenidən işlət:

```bash
set -o pipefail
sudo -u digione -H node /srv/digione/backend/scripts/sandbox-catalog.mjs export | sudo -u digione-sandbox -H node /srv/digione-sandbox/backend/scripts/sandbox-catalog.mjs import
```

## 2. Əsas domen üçün Nginx

**Aşağıdakı konfiqurasiya nümunədir; olduğu kimi serverə yapışdırma.** Mövcud əsas domenin upstream-i, API və static location-ları yoxlanılmalıdır. Private admin, API və başqa domenlərin vhost-u dəyişməməlidir. LIVE-nin əsl upstream-i və portu mütləq mövcud vhost-dan götürülməlidir.

HTTP context (`map`):

```nginx
map $digione_test_target $digione_web_upstream {
    default http://127.0.0.1:LIVE_WEB_PORT;
    sandbox http://127.0.0.1:4174;
}
map $digione_test_target $digione_api_upstream {
    default http://127.0.0.1:LIVE_API_PORT;
    sandbox http://127.0.0.1:4174;
}
map $digione_test_target $digione_overlay_key {
    default "";
    sandbox "NEW_SHARED_SECRET";
}
map $digione_test_target $digione_test_no_cache {
    default 0;
    sandbox 1;
}
```

Yalnız əsas `digione.az` HTTPS server blokunda:

```nginx
location = /__digione_overlay_auth {
    internal;
    proxy_method GET;
    proxy_pass http://127.0.0.1:LIVE_API_PORT/api/maintenance/sandbox-route;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header Host api.digione.az;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header Cookie "";
    proxy_set_header Authorization "";
    proxy_set_header X-Digione-Overlay-Key "NEW_SHARED_SECRET";
}
location / {
    auth_request /__digione_overlay_auth;
    auth_request_set $digione_test_target $upstream_http_x_digione_target;
    proxy_pass $digione_web_upstream;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Digione-Overlay-Key $digione_overlay_key;
    proxy_cache_bypass $digione_test_no_cache;
    proxy_no_cache $digione_test_no_cache;
}
```

`/api/`, `/assets/`, `/uploads/`, `/admin` və digər xüsusi location-lar varsa, həmin qaydanı uyğun LIVE upstream ilə hər trafiq növünə tətbiq etmək vacibdir. Əks halda sayt qarışıq mühitdən məlumat ala bilər. `/maintenance-gateway.php` health və mövcud LIVE qoruma yoxlaması öz canlı upstream-ində qalmalıdır. Nginx mütləq müştərinin təyin etdiyi `X-Digione-Overlay-Key` və `X-Forwarded-For` header-lərini əvəz etməlidir; upstream yalnız loopback olmalıdır. Nginx `auth_request` modulu tələb olunur. Nginx açarını ehtiva edən konfiqurasiyanı root oxuya biləcək şəkildə saxla. Konfiqurasiyanın backup-ını götür, `nginx -t` uğurlu olmayınca reload etmə. Test konfiqurasiyası uğursuz olduqda əvvəlki vhost-u bərpa et.

## 3. İstifadə qaydası

1. Sistem servisləri yenilənəndən və Nginx yoxlanandan sonra LIVE private admin panelə daxil ol.
2. Developer Access bölməsində cari IP-ni əlavə et, "Test ödəniş rejimi (əsas sayt)" seç və yadda saxla. Texniki rejim də aktiv olmalıdır.
3. `https://digione.az` aç. Brauzer soruşursa istifadəçi adı `sandbox`, şifrə `.env.sandbox` faylındakı ayrıca `SANDBOX_ACCESS_SECRET`-dir. TEST banneri görünməlidir. Sandbox test müştəri hesabı ilə daxil ol, LIVE hesabını istifadə etmə.
4. Məhsulu səbətə at, checkout-da **Test ödənişi** seç. Uğurlu, imtina, gözləmədə və digər ssenarilər mövcuddur. Gözləmədə seçildikdə ilk event emal olunduqdan sonra həmin ödəniş ekranında son nəticəni seç.
5. Mövcud Telegram admin botunda `/orders` yaz. `[TEST] TST-DGN-...` görünür. `/order TST-DGN-123`, `/accept TST-DGN-123`, `/status TST-DGN-123 completed Test delivery` əmrləri yalnız icazəli super admin və test rejimi aktiv olanda işləyir. LIVE botun orders/commands ayarları əvvəlki kimi aktiv olmalıdır. Telegram heç vaxt ödənişi özü təsdiqləmir.
6. Test admin tarixçəsi və diaqnostikası: əsas domendə `/admin` test mühitinin admin səhifəsidir, yalnız Basic IP gate arxasındadır. LIVE gizli admin subdomeni isə toggle üçün istifadə edilir.
7. Sınaq bitdikdə LIVE Developer Access-də yalnız Test ödəniş rejimi seçimini söndür. Texniki rejimi ayrıca istədiyin kimi saxla. Test sessiyası real sessiyadan ayrıdır.

## 4. Hədlər və yoxlama

Xarici provayder qoşulmayıbsa onun real bank callback-i və real təsdiq müddəti hələ ölçülə bilməz. Bu rejim mövcud ümumi biznes servislərini və test adapterlərini işlədir. Ortaq sistemdə olmayan funksiya (məsələn qismən refund) bu gateway-də də saxta uğur kimi göstərilmir. Real e-mail və əsas satış kanalına test mesajı getməməlidir; admin sifariş botu istisnadır və mesajlar `[TEST]` işarəlidir. Test DB işlək olduğu müddətdə ayrıca sandbox domeni tələb edilmir, amma arxa plandakı servis və DB saxlanmalıdır. Kataloq şəkilləri yalnız LIVE upload qovluğundadırsa test mühitinə ayrıca media kopyası lazımdır; real inventory və şəxsi faylları kopyalama.
