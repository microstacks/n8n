#!/bin/sh
set -eu

volume=${N8N_POSTGRES_VOLUME:-n8n-postgres}
container=$(docker ps -q --filter "volume=$volume")
case $container in
  ''|*[!0-9A-Fa-f]*) printf '%s\n' "Expected one running PostgreSQL container using $volume." >&2; exit 1 ;;
esac

scratch=$(mktemp -d)
result="/tmp/n8n-password-change-${scratch##*.}"
trap 'rm -f "$scratch/status"; rmdir "$scratch"; docker exec -d -u postgres "$container" rm -f "$result" "$result.tmp" >/dev/null 2>&1 || :' EXIT

# The Sandbox can detach exec I/O. Wait for a result written by psql instead
# of assuming that a successful Docker call means the SQL has completed.
docker exec -d -u postgres "$container" sh -c '
  code=0
  psql -Xq -w -v ON_ERROR_STOP=1 -U n8n -d n8n -c "$2" || code=$?
  printf "%s\n" "$code" > "$1.tmp" && mv "$1.tmp" "$1"
' -- "$result" "ALTER ROLE n8n PASSWORD 'n8n-local-postgres';"

attempt=0
while [ "$attempt" -lt 30 ]; do
  if docker cp "$container:$result" "$scratch/status" 2>/dev/null; then
    if grep -qx 0 "$scratch/status"; then
      printf '%s\n' 'PostgreSQL role password updated. Ready to redeploy n8n.'
      exit 0
    fi
    printf '%s\n' 'PostgreSQL rejected the password change. Do not stop the current deployment.' >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  sleep 1
done
printf '%s\n' 'Could not confirm the password change. Do not stop the current deployment.' >&2
exit 1
