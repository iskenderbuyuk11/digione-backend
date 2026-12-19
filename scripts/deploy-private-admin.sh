#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

[[ $EUID == 0 ]] || { echo 'Deploy əmri root hesabı tələb edir.' >&2; exit 1; }
exec 9>/run/lock/digione-deploy.lock
flock -n 9 || { echo 'Başqa deploy əməliyyatı davam edir.' >&2; exit 1; }

release=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
live=/srv/digione/backend
public=/var/www/digione
shared=/srv/digione/frontend
build="$release/.runtime/release/admin"
destination="$live/.runtime/release/admin"
host_cli="$release/scripts/admin-host.mjs"
[[ "$release" != "$live" ]] || { echo 'Deploy skriptini buraxılış qovluğundan başladın.' >&2; exit 1; }
test -f "$release/../frontend/.htaccess"

# The hostname, DNS and wildcard TLS must work before replacing any public files.
DIGIONE_ADMIN_PREFLIGHT_BUILD="$build" node "$host_cli" preflight
backup=$(mktemp -d /root/digione-before-private-admin-XXXXXXXX)
paths=(
    srv/digione/backend/.env srv/digione/backend/src
    srv/digione/backend/scripts var/www/digione/.htaccess
)
[[ ! -d "$live/deploy" ]] || paths+=(srv/digione/backend/deploy)
tar -czf "$backup/files.tar.gz" -C / "${paths[@]}"

activated=false
build_installed=false
nginx=/etc/nginx/conf.d/digione-admin-private.conf
before_nginx=$(cksum "$nginx" 2>/dev/null || :)
rollback() {
    local status=$?
    trap - ERR INT TERM
    set +e
    if "$activated" || [[ -f /root/.digione-admin-host/transaction.json ]]; then
        node "$host_cli" rollback
    fi
    tar -xzf "$backup/files.tar.gz" -C /
    if "$build_installed"; then mv -- "$destination" "$backup/failed-admin-build"; fi
    if [[ -d "$backup/admin-build" ]]; then
        mv -- "$backup/admin-build" "$destination"
    fi
    if [[ -d "$backup/public-admin" ]]; then mv -- "$backup/public-admin" "$public/admin"; fi
    if [[ -d "$backup/shared-admin" ]]; then mv -- "$backup/shared-admin" "$shared/admin"; fi
    systemctl restart digione-api
    echo "Deploy dayandı. Ehtiyat nüsxəsi: $backup" >&2
    exit "$status"
}
trap rollback ERR
trap 'false' INT TERM

install -d -o digione -g digione -m 0755 "$live/.runtime/release" "$live/deploy"
stage=$(mktemp -d "$live/.runtime/release/admin-install-XXXXXXXX")
rsync -a --chown=digione:digione "$build/" "$stage/"
chmod 750 "$stage"
[[ ! -d "$destination" ]] || mv -- "$destination" "$backup/admin-build"
mv -- "$stage" "$destination"
build_installed=true
for file in admin-hostname admin-site app auth config index security seo; do
    node --check "$release/src/$file.js"
    install -o digione -g digione -m 644 "$release/src/$file.js" "$live/src/"
done
install -o root -g root -m 644 "$release/scripts/"{admin-host.sh,admin-host.mjs,deploy-theme-logos.sh} "$live/scripts/"
install -o root -g root -m 644 "$release/deploy/nginx-admin.conf.template" "$live/deploy/"
install -m 644 "$release/../frontend/.htaccess" "$public/.htaccess"

node "$host_cli" apply
if [[ "$before_nginx" != "$(cksum "$nginx" 2>/dev/null || :)" ]]; then activated=true; fi
for uri in /admin /admin/login /admin/assets/admin.js; do
    code=$(curl -sS --max-time 5 --resolve digione.az:443:127.0.0.1 -o /dev/null -w '%{http_code}' "https://digione.az$uri")
    [[ "$code" == 404 ]] || { echo 'Köhnə giriş üçün 404 yoxlaması uğursuz oldu.' >&2; false; }
done
curl -fsS --max-time 5 -H 'Host: api.digione.az' http://127.0.0.1:4173/api/health/ready >/dev/null
[[ ! -d "$public/admin" ]] || mv -- "$public/admin" "$backup/public-admin"
[[ ! -d "$shared/admin" ]] || mv -- "$shared/admin" "$backup/shared-admin"
trap - ERR INT TERM
echo "Deploy tamamlandı. Ehtiyat nüsxəsi: $backup"
