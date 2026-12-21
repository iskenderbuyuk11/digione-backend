# DIGIONE Sandbox Gateway — quraşdırma, deploy və test

## Arxitektura

LIVE və SANDBOX eyni Node/Express və PostgreSQL commerce servislərindən istifadə edir.
SANDBOX ayrıca proses, ayrıca PostgreSQL bazası (adı mütləq *_sandbox ilə bitir),
ayrıca DB rolu və server sirləri ilə açılır. LIVE prosesindən sandbox DB-yə keçid yoxdur.
Frontend yalnız Sandbox hostundan xidmət edilir; frontend parametri rejimi dəyişmir.
LIVE admin → Sayt testləri → Sandbox idarəetməsi yalnız ayrıca admin URL-ni göstərir.
Sandbox super-admin panelində sessiyalar, ssenarilər, webhook, tam refund, faktiki
order history, ödənişlər, bonus, ailə, abunəlik, stok, Telegram outbox, audit və JSON hesabat var.

Miqrasiya 039: deployment_environment, sandbox_gateway_config, sandbox_gateway_sessions,
sandbox_gateway_events, sandbox_gateway_trace. LIVE miqrasiyası əlavə cədvəllər yaradır;
mövcud sifarişləri dəyişmir. LIVE və Sandbox startup DB markerini yoxlayır.

## 1. Commit və Git push (lokal PowerShell, hər iki repo ayrıdır)

```powershell
git -C backend status --short
git -C backend add .env.example .env.sandbox.example .gitignore package.json env.js src scripts migrations test docs
git -C backend commit -m "Add isolated DIGIONE Sandbox payment gateway"
git -C backend push origin main

git -C frontend status --short
git -C frontend add admin assets index.html pages
git -C frontend commit -m "Integrate Sandbox checkout and admin diagnostics"
git -C frontend push origin main
```

Real .env, .env.sandbox, DB dump, token, private keys və stok kodlarını commit etməyin.
DB inteqrasiyası QA-da uğurla yoxlanmadan LIVE deploy etməyin.

## 2. Sandbox-u LIVE-dan ayrı server qovluğunda işə sal

Ubuntu nümunəsi. Repo klonlama üçün mövcud təhlükəsiz Git autentifikasiya üsulundan istifadə edin.
LIVE qovluğunun, .env, uploads və private qovluqlarının surətini KOPYALAMAYIN.
Node >=24 tələb olunur. Mümkünsə ayrıca VM/ayrıca PostgreSQL klasteri seçin.

```bash
sudo adduser --system --group --home /srv/digione-sandbox digione-sandbox
sudo -u digione-sandbox git clone https://github.com/iskenderbuyuk11/digione-backend.git /srv/digione-sandbox/backend
sudo -u digione-sandbox git clone https://github.com/iskenderbuyuk11/digione-frontend.git /srv/digione-sandbox/frontend
cd /srv/digione-sandbox/backend
sudo -u digione-sandbox npm ci
```

PostgreSQL üçün ən təhlükəsiz seçim ayrıca klasterdir (Ubuntu paketlərində pg_lsclusters
ilə versiyanı yoxlayın; VERSION və boş portu faktiki serverə uyğun seçin).
Canlı klasterin içində heç bir test datası yaratmayın.

```bash
pg_lsclusters
# VERSION yerinə quraşdırılmış versiyanı yazın.
sudo pg_createcluster VERSION digione-sandbox --port=55433 --start
sudo -u postgres psql -p 55433
```

Ayrıca test klasterində SQL:

```sql
CREATE ROLE digione_sandbox_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
\password digione_sandbox_app
CREATE DATABASE digione_sandbox OWNER digione_sandbox_app;
REVOKE CONNECT ON DATABASE digione_sandbox FROM PUBLIC;
GRANT CONNECT ON DATABASE digione_sandbox TO digione_sandbox_app;
\q
```

```bash
cd /srv/digione-sandbox/backend
sudo -u digione-sandbox cp .env.sandbox.example .env.sandbox
sudo chmod 600 .env.sandbox
sudo -u digione-sandbox nano .env.sandbox
```

SANDBOX_DATABASE_URL-də portu 55433 və ayrıca DB rolunun şifrəsini yazın (URL encode).
Beş ayrı açar yaradın, hər biri üçün ayrıca `openssl rand -hex 32` icra edin:
SANDBOX_SESSION_SECRET, SANDBOX_INVENTORY_KEY, SANDBOX_SETUP_TOKEN,
SANDBOX_WEBHOOK_SECRET, SANDBOX_ACCESS_SECRET. LIVE açarlarından istifadə etməyin.
SUBDOMAIN eyni olmalıdır (APP_ORIGIN/API_ORIGIN/SUPPORT_ORIGIN/STREAMER_ORIGIN),
HOST=127.0.0.1, PORT=4174, ADMIN_HOSTNAME boş. FRONTEND_DIR=../frontend.
DNS sandbox.digione.az üçün serverin IP-sinə yönləndirilir və ayrıca etibarlı TLS tələb olunur.
Sandbox gateway ilkin olaraq deaktivdir.

```bash
sudo -u digione-sandbox npm run sandbox:init
```

Mövcud source katalog seed olunur və əlavə 3 sintetik test məhsulu, automatic/abunəlik
üçün 20 qeyri-real kod, manual məhsul üçün 20 test stok vahidi yaradılır.
Test ticarət template-ləri yalnız Sandbox admin vasitəsilə konfiqurasiya edilir.
Hüquqi qaydalar və sistem parametrləri eyni servisdə işləyir. Yalnız test sənədləri istifadə edin.

systemd /etc/systemd/system/digione-sandbox.service:

```ini
[Unit]
Description=DIGIONE isolated sandbox
After=network.target postgresql.service
[Service]
Type=simple
User=digione-sandbox
Group=digione-sandbox
WorkingDirectory=/srv/digione-sandbox/backend
Environment=NODE_ENV=production
ExecStart=/usr/bin/node scripts/sandbox.mjs start
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
```

Node yolu faktiki `command -v node` ilə təsdiqlənməlidir.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now digione-sandbox
sudo systemctl status digione-sandbox --no-pager
sudo journalctl -u digione-sandbox -n 60 --no-pager
```

HTTPS reverse proxy: yalnız sandbox.digione.az hostunu 127.0.0.1:4174-ə yönləndirin.
Nginx existing TLS vhost location / daxilində:
```nginx
proxy_pass http://127.0.0.1:4174;
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto https;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Host $host;
proxy_set_header Authorization $http_authorization;
```
Apache mod_proxy TLS vhost alternativi:
```apache
ProxyPreserveHost On
RequestHeader set X-Forwarded-Proto "https"
RequestHeader unset X-Forwarded-For
ProxyPass / http://127.0.0.1:4174/
ProxyPassReverse / http://127.0.0.1:4174/
```
TLS konfiqurasiyasını faktiki serverə uyğun qurun; hazır LIVE virtual hostları dəyişməyin.
Yalnız istifadə etdiyiniz proxy-ni konfiqurasiya edin. Proxy config testini/reload-u unutmayın.

## 3. İstifadə qaydası

1. https://sandbox.digione.az/admin/login açın. Browser Basic Auth-da istifadəçi adı
   `sandbox`, şifrə SANDBOX_ACCESS_SECRET. Bu açarı yalnız test icazəli heyətlə paylaşın.
2. Ayrı test administratoru yaradın: SANDBOX_SETUP_TOKEN və sintetik e-poçt,
   yeni şifrə, MFA. LIVE admin credentials istifadə etməyin.
3. Sayt testləri → Sandbox idarəetməsi → gateway-i aktivləşdirin və standart
   ssenari/gözləmə müddəti seçin. Test xəbərdarlıqları üçün Telegram extension policy-ni ayrıca aktivləşdirin.
4. Eyni hostda /register ilə test müştərisi yaradın (məsələn @example.invalid).
   Test məhsulu seçib checkout-a keçin. DIGIONE Sandbox seçin, readonly sintetik kart və 3DS
   təsdiqini istifadə edin. Ödənişi seçdiyiniz ssenari ilə tamamlayın.
5. Admin → Sayt testləri → Sandbox idarəetməsi → sessiya → Bax: transaction/trace,
   order history, status, ledger və webhook. Manual sifarişlər adi Sifarişlər bölməsindən
   tamamlanır. Tam refund və replay sandbox simulatorundan edilir.
6. Test email/Telegram default olaraq yalnız sandbox outbox-a düşür. E-mail test
   qutusunu və Telegram outbox-u Sandbox panelindən oxuyun. Real göndəriş test etmək üçün
   yalnız ayrı SANDBOX_SMTP_* və SANDBOX_EMAIL_TEST_TO, ya da ayrıca test bot tokeni və
   SANDBOX_TELEGRAM_TEST_CHAT_ID daxil edin. Telegram aktivdirsə bütün LIVE kanal/qrupların
   ID-lərini SANDBOX_BLOCKED_LIVE_TELEGRAM_IDS-də yazmaq məcburidir. Admin bot polling
   sandbox-da deaktivdir. Real müştəri alıcısı heç vaxt SMTP-yə ötürülmür.
7. Geri ödəniş tam refund-da eyni commerce servisi ilə icra olunur. Qismən refund
   hazırkı shared commerce yalnız tam refund-u dəstəklədiyi üçün təhlükəsiz şəkildə
   diaqnostik xəta kimi qeydə alınır; balans dəyişmir. LIVE və SANDBOX müqayisəsi
   gələcək real provayderin callback müqaviləsi hazır olduqda ayrıca doğrulanmalıdır.

Tam sıfırlama — yalnız SANDBOX, bütün test admin/müştəri/məhsul/sifariş məlumatları silinir.
Xidməti dayandırın, lazım olan test hesabatlarını əvvəlcə ixrac edin. DB marker və aktiv
connection yoxlanılır. Bu DB sıfırlamasıdır; ayrı test upload faylları avtomatik silinmir. LIVE servisində bu əmri heç vaxt işlətməyin:

```bash
sudo systemctl stop digione-sandbox
cd /srv/digione-sandbox/backend
sudo -u digione-sandbox npm run sandbox:reset -- --confirm=RESET_SANDBOX_ONLY
sudo systemctl start digione-sandbox
```

## 4. LIVE yeniləmə (yalnız QA uğurlu olduqdan sonra)

LIVE deploy üçün əvvəlki faktiki repo və servis yolu saxlanılır. /srv/digione/backend
repo-dursa, aşağıdakılar mümkün nümunədir; git repo deyilsə, mövcud release prosedurundan
istifadə edin. Live admin URL sertifikat/proxy dəyişdirilmir. DB backup alın.
Miqrasiyanı LIVE prosesini restart etməzdən əvvəl icra etmək **mütləqdir**, çünki
startup yeni deployment_environment markerini yoxlayacaq.

```bash
cd /srv/digione/backend
git status --short
git pull --ff-only origin main
npm ci
NODE_ENV=production npm run migrate
# Real systemd adını yoxlayın: systemctl list-units --type=service | grep digione
sudo systemctl restart digione-api
sudo systemctl status digione-api --no-pager
```

Frontend source repoda `git pull --ff-only origin main`, sonra mövcud frontend deploy
və private admin build/release proseduru. LIVE-də `SANDBOX_ADMIN_URL=https://sandbox.digione.az/admin`
yalnız super-admin linki üçündür, Sandbox DB URL və sirləri LIVE .env-ə yazılmır.
Sandbox hostunun frontend/admin faylları eyni source repodan ayrıca xidmət edilir.
Demo ödəniş qəbzləri LIVE-də əvvəlki qaydada qalır, real sifariş təsdiqləmir.

## 5. Testlər

Mövcud responsiv testlər və sandbox unit testlər:
```bash
node --test --test-concurrency=1 test/sandbox-unit.test.js test/customer-experience-responsive.test.js test/extensions-responsive.test.js test/profile-footer.test.js test/referral-browser-state.test.js
```
DB integration üçün yalnız müvəqqəti lokal, adı qa_..._sandbox olan test bazası
yaradın. Test həmin test schema-nı yenidən yaradır. LIVE və daimi Sandbox DB-yə verməyin.
```bash
TEST_SANDBOX_DATABASE_URL=postgresql://qa_user:QA_PASSWORD@127.0.0.1:55433/qa_digione_sandbox node --test test/sandbox-gateway.test.js
```

QA integration HTTP checkout, owner scope, Basic auth, duplicate create/settlement,
signature/replay, stock race, refund, subscription renewal, gift/family və notification
sink ssenarilərini yoxlayır. Bu iş zamanı ayrılmış PostgreSQL test instansiyasının
başladılması mühitin təhlükəsizlik yoxlamasında bloklandı. DB integration nəticəsini
uğurlu hesab etməyin. Real browser E2E və real provider müqayisəsi də icra edilməyib.
