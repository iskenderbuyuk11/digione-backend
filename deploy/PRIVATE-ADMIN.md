# DigiOne admin hostu

İctimai sayt və admin paneli ayrıca artefaktlardan yerləşdirilir. Admin API eyni origin-də işləyir. Mövcud MFA və rol yoxlamaları qüvvədə qalır. Dəstək operatorları `https://supportadmin.digione.az` ünvanından istifadə edir.

## DNS və TLS

Spaceship Advanced DNS bölməsində `digione.az` zonasında `A` növü ilə `*` adını `79.98.30.36` ünvanına yönəldin. Mümkündürsə TTL `300` seçin. Mövcud `@`, `www`, `api`, dəstək, yayımçı və poçt qeydlərini saxlayın. `admin` və ya `panel` üçün ayrı köhnə qeyd varsa, onu silin ki, wildcard 404 serveri həmin sorğulara cavab versin.

Cloudflare sonradan səlahiyyətli DNS provayderi olarsa, bu konfiqurasiyada `*` qeydini **DNS only** saxlayın. Cloudflare proxy istifadə ediləcəksə onun wildcard edge sertifikatını təmin edin, **Full (strict)** seçin və origin IP yoxlamasını həmin topologiyaya uyğunlaşdırın.

Serverdə wildcard sertifikat üçün bu əmri işə salın.

```bash
certbot certonly --manual --preferred-challenges dns --cert-name digione-admin-wildcard -d '*.digione.az'
```

Certbot-un göstərdiyi dəyəri Spaceship-də `_acme-challenge` adlı TXT qeydinə daxil edin. Qeyd yayıldıqdan sonra Certbot-da davam edin. Sertifikatın domen siyahısına xüsusi admin adı daxil edilmir. Əl ilə DNS təsdiqi ilə alınan sertifikatı vaxtında eyni üsulla yeniləyin və Nginx-i reload edin. Avtomatik yeniləmə üçün DNS-01 inteqrasiyası tələb olunur.

## Ayrı buraxılış

Layihənin `backend` qovluğunda `npm run build:admin` əmrini işlədin. Artefakt `backend/.runtime/release/admin` qovluğunda yaranır. `npm run build:frontend` yalnız ictimai buraxılışı hazırlayır.

Root-a məxsus müvəqqəti buraxılış qovluğunda bu faylları yerləşdirin.

- `backend/src/` dəyişiklikləri və `backend/scripts/admin-host.sh`, `admin-host.mjs`, `deploy-private-admin.sh`, `deploy-theme-logos.sh`.
- `backend/deploy/nginx-admin.conf.template` və build artefaktı `backend/.runtime/release/admin/`.
- `frontend/.htaccess`.

Sertifikat tamamlandıqdan sonra müvəqqəti buraxılış qovluğundan bu əmrləri işlədin.

```bash
bash backend/scripts/admin-host.sh generate
bash backend/scripts/deploy-private-admin.sh
bash /srv/digione/backend/scripts/admin-host.sh check
```

Deploy əvvəlcə DNS, wildcard sertifikatı və build-i yoxlayır. Sonra köhnə girişlərin `404` cavabını və canlı API-nin işlədiyini yoxlayır. Bu buraxılış baza sxemini dəyişmir.

## Terminaldan idarəetmə

```bash
bash /srv/digione/backend/scripts/admin-host.sh show
bash /srv/digione/backend/scripts/admin-host.sh generate --new
bash /srv/digione/backend/scripts/admin-host.sh show --pending
bash /srv/digione/backend/scripts/admin-host.sh apply
bash /srv/digione/backend/scripts/admin-host.sh check
bash /srv/digione/backend/scripts/admin-host.sh rotate
bash /srv/digione/backend/scripts/admin-host.sh disable
bash /srv/digione/backend/scripts/admin-host.sh rollback
```

`show` və `show --pending` domeni root terminalında göstərir. `generate` aktiv hostu dəyişmədən namizəd hazırlayır. `apply` namizədi aktivləşdirir. `rotate` bunu bir əmrlə edir və əvvəlki host wildcard `404` qaydasına düşür. Aktiv ad `/srv/digione/backend/.env` faylında `ADMIN_HOSTNAME` kimi qalır. Ad dəyişdikdən sonra yeni hostda yenidən giriş tələb olunur.
