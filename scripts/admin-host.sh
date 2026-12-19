#!/usr/bin/env bash
set -euo pipefail
if [[ $EUID != 0 ]]; then
    echo 'Admin hostu yalnız root hesabından idarə olunur.' >&2
    exit 1
fi
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
exec flock -n /run/lock/digione-deploy.lock node "$script_dir/admin-host.mjs" "$@"
