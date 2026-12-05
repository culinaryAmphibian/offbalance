#!/usr/bin/env bash
# Builds the frontend against a deployed API and publishes it as a static site to the
# Vercel project "offbalance" (https://offbalance-iota.vercel.app). Needs `vercel login`.
#
#   frontend/scripts/deploy-vercel.sh https://18-118-215-67.sslip.io:5000
#
# The browser calls the API directly, so the server must allow the site's origin:
# CORS_ORIGINS=https://offbalance-iota.vercel.app in server/.env.prod.
set -euo pipefail
api_url="${1:?usage: $0 <https://api-host:port>}"
[[ "$api_url" == https://* ]] || { echo "The API URL must use HTTPS." >&2; exit 2; }
frontend="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

cd "$frontend"
VITE_API_MODE=api VITE_API_BASE_URL="$api_url" npx vite build --outDir "$out/site" --emptyOutDir
# a plain static site: no install or build step on Vercel
printf '{ "framework": null, "buildCommand": "", "installCommand": "", "outputDirectory": "." }\n' > "$out/site/vercel.json"

cd "$out/site"
vercel link --yes --project offbalance >/dev/null
rm -f .env.local   # `vercel link` writes an OIDC token; never publish it
vercel deploy --prod --yes
