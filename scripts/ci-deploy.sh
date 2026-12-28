#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  echo "CLOUDFLARE_API_TOKEN is missing on the deploy agent."
  exit 1
fi
if [[ -z "${TURNSTILE_SECRET:-}" || -z "${LINEAR_API_KEY:-}" || -z "${TURNSTILE_HOSTNAMES:-}" ]]; then
  echo "The deploy agent is missing the report-form secrets."
  exit 1
fi
if [[ "${TURNSTILE_HOSTNAMES}" == *localhost* || "${TURNSTILE_HOSTNAMES}" == *127.0.0.1* ]]; then
  echo "TURNSTILE_HOSTNAMES must be the public site hostname."
  exit 1
fi
if [[ "${BUILDKITE_BRANCH:-}" != "main" || "${BUILDKITE_PULL_REQUEST:-false}" != "false" ]]; then
  echo "Deploy only runs for main."
  exit 1
fi

put_secret() {
  printf '%s' "$2" | npx wrangler secret put "$1"
}

npm ci
bash scripts/fetch-catalog-repos.sh
export RIMWORLD_MODS="$PWD/.catalog-sources/rimworld"
export SUNHAVEN_MODS="$PWD/.catalog-sources/sunhaven"
export SEVENDAYS_MODS="$PWD/.catalog-sources/sevendays"
# The live releases list before this deploy, so new versions can be announced after it.
curl -fsS -H 'Cache-Control: no-cache' https://azraelsmods.com/releases.json -o .releases-before.json || rm -f .releases-before.json
# The print shop's R2 bucket. The main site binds it too (Ko-fi payments for shop orders land
# on azraelsmods.com/api/kofi), so it has to exist before the main deploy.
npx wrangler r2 bucket create azraels-prints >/dev/null 2>&1 || true
npm run deploy
if [[ -n "${DISCORD_WEBHOOK_URL:-}" ]]; then
  node scripts/announce-releases.mjs "$( [[ -f .releases-before.json ]] && echo .releases-before.json )" dist/releases.json || true
fi
put_secret TURNSTILE_SECRET "$TURNSTILE_SECRET"
put_secret LINEAR_API_KEY "$LINEAR_API_KEY"
put_secret TURNSTILE_HOSTNAMES "$TURNSTILE_HOSTNAMES"
if [[ -n "${NEXUSMODS_API_KEY:-}" ]]; then
  put_secret NEXUSMODS_API_KEY "$NEXUSMODS_API_KEY"
else
  echo "NEXUSMODS_API_KEY is not on the deploy agent. Nexus download counts will not refresh."
fi
if [[ -n "${ADMIN_TOKEN:-}" ]]; then
  put_secret ADMIN_TOKEN "$ADMIN_TOKEN"
fi
# "Paid via Ko-fi" pings for print shop orders come from the main site's /api/kofi.
if [[ -n "${PRINTS_ORDER_WEBHOOK:-}" ]]; then
  put_secret PRINTS_ORDER_WEBHOOK "$PRINTS_ORDER_WEBHOOK"
fi

# Kat's RICS is its own worker. A failure here leaves the main site deploy in place.
if npm run deploy:kats; then
  if [[ -n "${KATS_UPLOAD_TOKEN:-}" ]]; then
    printf '%s' "$KATS_UPLOAD_TOKEN" | npx wrangler secret put KATS_UPLOAD_TOKEN --config kats/wrangler.jsonc || echo "The Kat's RICS upload password was not updated."
  fi
else
  echo "The Kat's RICS deploy failed. The main site is already live."
fi

# Lantern deploys from here only once LANTERN_DEPLOY=1 is on the deploy agent. Until then
# the Programs repo's own Buildkite pipeline keeps deploying lantern.azraelsmods.com.
if [[ "${LANTERN_DEPLOY:-}" == "1" ]]; then
  if ! npm run deploy:lantern; then
    echo "The lantern.azraelsmods.com deploy failed. The main site is already live."
  fi
else
  echo "LANTERN_DEPLOY is not 1 on the deploy agent. Lantern still deploys from the Programs repo."
fi

# The other subdomains are small Workers of their own. Each failure is reported and
# leaves everything else live.
for site in docs live status poi prints; do
  if ! npm run "deploy:$site"; then
    echo "The $site.azraelsmods.com deploy failed. The main site is already live."
  fi
done
# The POI page's tokens. Without POI_INGEST_TOKEN the page refuses every report from the
# game server; without POI_VIEW_TOKEN the page is public. Set once with wrangler instead if
# they are not on the deploy agent.
for secret in POI_INGEST_TOKEN POI_VIEW_TOKEN; do
  if [[ -n "${!secret:-}" ]]; then
    printf '%s' "${!secret}" | npx wrangler secret put "$secret" --config poi/wrangler.jsonc || echo "$secret was not updated on poi.azraelsmods.com."
  fi
done
# The print shop's /admin uses the same password as the main /admin.
if [[ -n "${ADMIN_TOKEN:-}" ]]; then
  printf '%s' "$ADMIN_TOKEN" | npx wrangler secret put ADMIN_TOKEN --config prints/wrangler.jsonc || echo "The print shop admin password was not updated."
fi
# PayPal Checkout on the print shop. PAYPAL_ENV=sandbox while testing; leave it unset for live.
for secret in PAYPAL_CLIENT_ID PAYPAL_CLIENT_SECRET PAYPAL_ENV RESEND_API_KEY PRINTS_EMAIL_FROM PRINTS_EMAIL_DAILY_LIMIT PRINTS_EMAIL_MONTHLY_LIMIT; do
  if [[ -n "${!secret:-}" ]]; then
    printf '%s' "${!secret}" | npx wrangler secret put "$secret" --config prints/wrangler.jsonc || echo "$secret was not updated on prints.azraelsmods.com."
  fi
done
if [[ -n "${PRINTS_ORDER_WEBHOOK:-}" ]]; then
  printf '%s' "$PRINTS_ORDER_WEBHOOK" | npx wrangler secret put PRINTS_ORDER_WEBHOOK --config prints/wrangler.jsonc || echo "The print shop order webhook was not updated."
fi
if [[ -n "${STATUS_WEBHOOK_URL:-}" ]]; then
  printf '%s' "$STATUS_WEBHOOK_URL" | npx wrangler secret put STATUS_WEBHOOK_URL --config status/wrangler.jsonc || echo "The status alert webhook was not updated."
fi
