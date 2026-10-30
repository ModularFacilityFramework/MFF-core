#!/usr/bin/env bash
# Restarts the systemd service that runs THIS checkout's backend, whatever that unit is
# called. A deployment's unit name is whatever its admin named it when copying
# services/mff-backend-*.service.example (several MFF-core checkouts can live on one
# machine, each with its own unit), so a hardcoded name restarts the wrong one. The unit
# is found by its WorkingDirectory: this repo's App_backend.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
want="$repo/App_backend"

units="$(systemctl show -p Id -p WorkingDirectory '*.service' 2>/dev/null | awk -v want="$want" '
  BEGIN { RS = ""; FS = "\n" }
  {
    id = ""; wd = ""
    for (i = 1; i <= NF; i++) {
      if ($i ~ /^Id=/) id = substr($i, 4)
      if ($i ~ /^WorkingDirectory=/) wd = substr($i, 18)
    }
    if (wd == want) print id
  }')"

if [ -z "$units" ]; then
  echo "No running systemd service has WorkingDirectory=$want." >&2
  echo "Is the backend installed as a service from this checkout? See the README (Production Deployment)." >&2
  exit 1
fi

for unit in $units; do
  echo "Restarting $unit"
  sudo systemctl restart "$unit"
done
