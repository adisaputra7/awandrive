#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Helper Script: Push Source Code AwanDrive ke GitHub (adisaputra7/awandrive)
# Penggunaan:
#   bash scripts/push-github.sh
#   (atau berikan URL repo lain sebagai argumen pertama)
# ==============================================================================

TARGET="${1:-https://github.com/adisaputra7/awandrive.git}"

if ! command -v git >/dev/null 2>&1; then
  echo "Error: 'git' belum terpasang di komputer/VPS Anda."
  exit 1
fi

if [ ! -d ".git" ]; then
  echo "==> Menginisialisasi repositori Git lokal..."
  git init -b main
fi

git add .
if ! git diff --cached --quiet; then
  git commit -m "feat: release open-source AwanDrive self-hosted VPS cloud storage"
fi

if git remote get-url origin >/dev/null 2>&1; then
  git remote set-url origin "${TARGET}"
else
  git remote add origin "${TARGET}"
fi

git branch -M main

echo "==> Menyinkronkan dengan commit awal (LICENSE) di ${TARGET}..."
if git fetch origin main >/dev/null 2>&1; then
  git merge origin/main --allow-unrelated-histories -X ours --no-edit || true
fi

echo "==> Mengunggah seluruh kode sumber ke ${TARGET}..."
git push -u origin main
echo "==> Selesai! Seluruh source code AwanDrive telah tersimpan di ${TARGET}"
