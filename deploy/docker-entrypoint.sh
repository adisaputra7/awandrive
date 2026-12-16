#!/bin/sh
set -e

# Pastikan folder data (yang biasanya di-bind-mount dari host) dapat ditulis
# oleh user non-root "awandrive", lalu turunkan hak akses sebelum menjalankan server.
DATA="${DATA_DIR:-/app/data}"
mkdir -p "${DATA}/uploads"

if [ "$(id -u)" = "0" ]; then
  APP_UID="$(id -u awandrive)"
  if [ "$(stat -c %u "${DATA}")" != "${APP_UID}" ] || [ "$(stat -c %u "${DATA}/uploads")" != "${APP_UID}" ]; then
    chown -R awandrive:awandrive "${DATA}"
  fi
  exec su-exec awandrive "$@"
fi

exec "$@"
