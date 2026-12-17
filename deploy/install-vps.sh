#!/usr/bin/env bash
# Kompatibilitas v1: skrip lama ini sekarang meneruskan ke deploy/install.sh
# Penggunaan: sudo bash deploy/install-vps.sh [domain] [--nginx]
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "${DIR}/install.sh" "$@"
