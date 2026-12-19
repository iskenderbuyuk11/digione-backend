#!/usr/bin/env bash
# Deploy the loading screen and theme-logo settings from the two GitHub repos.
set -Eeuo pipefail
umask 022

if [[ $EUID -ne 0 ]]; then
    echo 'Bu əmri serverdə root istifadəçisi ilə işlədin.' >&2
    exit 1
fi
if grep -Eq '^ADMIN_HOSTNAME=.+' /srv/digione/backend/.env; then
    echo 'Bu köhnə buraxılış ayrıca admin hostu ilə uyğun deyil.' >&2
    exit 1
fi
for command in git rsync tar curl node systemctl flock; do
    command -v "$command" >/dev/null || { echo "Əmr tapılmadı: $command" >&2; exit 1; }
done

exec 9>/run/lock/digione-deploy.lock
flock -n 9 || { echo 'Digər deploy davam edir. Tamamlanmasını gözləyin.' >&2; exit 1; }

for directory in /var/www/digione /srv/digione/frontend /srv/digione/backend; do
    [[ -d "$directory" ]] || { echo "Qovluq tapılmadı: $directory" >&2; exit 1; }
done

release=$(mktemp -d /root/digione-logo-release-XXXXXXXX)
chmod 700 "$release"
backup="$release/before-deploy.tar.gz"
echo 'GitHub-dan fayllar alınır...'
git clone --quiet --depth 1 --branch main https://github.com/iskenderbuyuk11/digione-frontend.git "$release/frontend"
git clone --quiet --depth 1 --branch main https://github.com/iskenderbuyuk11/digione-backend.git "$release/backend"
# Pin the matching frontend/backend revisions for this feature release.
git -C "$release/frontend" fetch --quiet --depth 1 origin 7f8b10ab9c9466a11be8060e6c87d5b66af3ee1d 4ca07243005ab6c7093201ba8dd9c6c140c90012
git -C "$release/frontend" checkout --quiet --detach 4ca07243005ab6c7093201ba8dd9c6c140c90012
git -C "$release/frontend" diff --name-only --diff-filter=D -z 7f8b10ab9c9466a11be8060e6c87d5b66af3ee1d HEAD -- admin/ > "$release/removed-admin-files"
git -C "$release/backend" fetch --quiet --depth 1 origin 873a7b654b56cd51a926a6c6522a209eae2141ef
git -C "$release/backend" checkout --quiet --detach FETCH_HEAD

for file in modules.js admin.js storefront.js; do
    test -s "$release/backend/src/$file"
    node --check "$release/backend/src/$file"
done
test -s "$release/frontend/admin/pages/index.html"
test -s "$release/frontend/admin/pages/login.html"
test -s "$release/frontend/admin/assets/admin-interface.css"
test -s "$release/frontend/assets/js/branding.js"
test -s "$release/frontend/assets/js/page-loader.js"

echo 'Ehtiyat nüsxəsi yaradılır...'
tar -czf "$backup" -C / \
    var/www/digione srv/digione/frontend \
    srv/digione/backend/src/modules.js \
    srv/digione/backend/src/admin.js \
    srv/digione/backend/src/storefront.js
chmod 600 "$backup"

rollback() {
    local status=$?
    trap - ERR INT TERM
    set +e
    echo 'Deploy tamamlanmadı. Əvvəlki fayllar bərpa edilir...' >&2
    systemctl stop digione-api
    if tar -xzf "$backup" -C /; then
        if systemctl start digione-api; then
            echo "Əvvəlki fayllar bərpa edildi. Ehtiyat nüsxəsi: $backup" >&2
        else
            echo "Fayllar bərpa edildi, amma servis başlamadı. Ehtiyat nüsxəsi: $backup" >&2
        fi
    else
        echo "Bərpa alınmadı. Ehtiyat nüsxəsi: $backup" >&2
    fi
    exit "${status:-1}"
}
trap rollback ERR
trap 'false' INT TERM

echo 'Loading və loqo dəyişiklikləri yerləşdirilir...'
rsync -a --exclude='.git/' --exclude='.cpanel.yml' "$release/frontend/" /var/www/digione/
rsync -a --exclude='.git/' --exclude='.cpanel.yml' "$release/frontend/" /srv/digione/frontend/
while IFS= read -r -d '' file; do
    rm -f -- "/var/www/digione/$file" "/srv/digione/frontend/$file"
done < "$release/removed-admin-files"
for file in modules.js admin.js storefront.js; do
    install -o digione -g digione -m 644 "$release/backend/src/$file" "/srv/digione/backend/src/$file"
done
chown -R digione:digione /srv/digione/frontend
systemctl restart digione-api

curl -fsS --retry 8 --retry-delay 1 --retry-all-errors --connect-timeout 3 --max-time 5 \
    -H 'Host: api.digione.az' http://127.0.0.1:4173/api/health -o "$release/health.json"
curl -fsS --connect-timeout 3 --max-time 10 \
    -H 'Host: api.digione.az' http://127.0.0.1:4173/api/branding -o "$release/branding.json"
node - "$release/health.json" "$release/branding.json" <<'NODE'
const fs = require('node:fs');
const health = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const branding = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
if (health.ok !== true || typeof branding.logoLight !== 'string' || typeof branding.logoDark !== 'string') {
    throw new Error('API yoxlaması uğursuz oldu.');
}
NODE

trap - ERR INT TERM
echo 'Deploy tamamlandı. Saytı və admin panelini Ctrl+Shift+R ilə yeniləyin.'
echo "Ehtiyat nüsxəsi: $backup"
