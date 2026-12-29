#!/bin/sh
set -eu

here=$(CDPATH='' cd "$(dirname "$0")" && pwd)
prefix=${N8N_VOLUME_PREFIX:-}
case $prefix in
  *[!A-Za-z0-9_.-]*) printf '%s\n' 'Invalid volume prefix.' >&2; exit 1 ;;
esac

# The same pinned image as the root block; this uses only its bundled Node.js.
image='docker.n8n.io/n8nio/n8n@sha256:ff6579e7045a8916ea101cc11081ed7a3593d5cab61ad31d07fa48d2e1155f9b'
volumes=$(docker volume ls --format '{{.Name}}')
set -- --mount "type=volume,source=${prefix}n8n-db-password,target=/password-volume"
for volume in n8n-state n8n-postgres n8n-credentials; do
  if printf '%s\n' "$volumes" | grep -Fxq "${prefix}${volume}"; then
    set -- "$@" --mount "type=volume,source=${prefix}${volume},target=/previous/$volume,readonly"
  fi
done
if [ "${POSTGRES_PASSWORD+x}" = x ]; then
  set -- "$@" --env POSTGRES_PASSWORD
fi

container=$(docker create --network none --user 0:0 "$@" --entrypoint node "$image" \
  -e "$(cat "$here/prepare-postgres.cjs")" prepare-postgres-volume)
trap 'docker rm -f "$container" >/dev/null' EXIT
docker start "$container" >/dev/null
result=$(docker wait "$container")
docker logs "$container"
[ "$result" = 0 ]
