#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
# Cron must use the same pinned Node runtime as the API.
exec node scripts/syncInstagramReels.js
