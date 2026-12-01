#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_REF:-}" == refs/heads/qa/private-operator-browser-20261201 ]]
source ops/browser-qa/access.env
export KOMA_BROWSER_SESSION_EDGE_KEY=$(python -c 'from secrets import token_urlsafe;print(token_urlsafe(32))')
export SECRET_KEY=$(python -c 'from secrets import token_urlsafe;print(token_urlsafe(40))')
export ENCRYPTION_KEY=$(python -c 'from cryptography.fernet import Fernet;print(Fernet.generate_key().decode())')
echo "::add-mask::$KOMA_BROWSER_SESSION_EDGE_KEY"
echo "::add-mask::$SECRET_KEY"
echo "::add-mask::$ENCRYPTION_KEY"
export KOMA_BROWSER_SESSION_ENABLED=true KOMA_BROWSER_SESSION_PILOT_TENANTS=99001 ENVIRONMENT=test KOMA_PRIVATE_QA=1
export SUPABASE_URL=https://mock-test-supabase.local SUPABASE_SERVICE_ROLE_KEY=isolated-qa-no-real-key
export KOMA_QA_SHA=34ad19c88a69ac9f72c06f16d4460ac84dffd3bd
export DATABASE_URL="postgresql://postgres:synthetic-ci-only-db-password@127.0.0.1:5432/koma_browser_qa_test"
export MIGRATION_DATABASE_URL="$DATABASE_URL"
export PGPASSWORD=synthetic-ci-only-db-password
psql -h 127.0.0.1 -U postgres -d koma_browser_qa_test -c 'CREATE ROLE anon; CREATE ROLE authenticated;'
(cd backend && python -m alembic upgrade head >/tmp/private-qa-migrations.log 2>&1) || { tail -30 /tmp/private-qa-migrations.log; exit 1; }
curl -fsSL --retry 2 https://github.com/cloudflare/cloudflared/releases/download/2026.11.2/cloudflared-linux-amd64 -o /tmp/koma-qa-cloudflared
chmod 700 /tmp/koma-qa-cloudflared
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT
trap 'exit 143' TERM INT
/tmp/koma-qa-cloudflared tunnel --url http://127.0.0.1:8377 --protocol http2 --no-autoupdate >/tmp/private-qa-tunnel.log 2>&1 &
pids+=($!)
for i in {1..50}; do
  url=$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' /tmp/private-qa-tunnel.log | grep -v '^https://api\.' | head -1 || true)
  if [[ -n "$url" ]]; then break; fi
  kill -0 "${pids[0]}" || { tail -8 /tmp/private-qa-tunnel.log;exit 1; }
  sleep 1
done
[[ -n "${url:-}" ]]
export KOMA_BROWSER_SESSION_QA_ORIGIN="$url" KOMA_PUBLIC_APP_URL="$url" KOMA_PUBLIC_API_URL="$url"
export VITE_API_URL="$url" VITE_WS_URL="wss://${url#https://}"
export VITE_KOMA_BROWSER_SESSION_PILOT=1 VITE_KOMA_BROWSER_SESSION_QA_HOST="${url#https://}"
(cd backend && exec python -m uvicorn qa_private_session:app --host 127.0.0.1 --port 8397 --no-access-log) >/tmp/private-qa-backend.log 2>&1 &
pids+=($!)
npm run build >/tmp/private-qa-build.log 2>&1 || { tail -24 /tmp/private-qa-build.log; exit 1; }
node ops/browser-qa/private-edge.mjs >/tmp/private-qa-edge.log 2>&1 &
pids+=($!)
for i in {1..45}; do
  if [ "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 6 "$url/qa-status" || true)" = 401 ] && curl -fsS --max-time 4 http://127.0.0.1:8397/__ping >/dev/null; then
    echo "PRIVATE_QA_READY=$url"
    echo "PRIVATE_QA_EXPIRES_UTC=$(date -u -d '+22 minutes' '+%H:%M')"
    printf '%s\n' "$url" > /tmp/private-qa-url.txt
    date -u -d '+22 minutes' '+%H:%M UTC' >> /tmp/private-qa-url.txt
    trap - EXIT
    exit 0
  fi
  sleep 1
done
echo "Private HTTPS/auth unreachable"; tail -8 /tmp/private-qa-tunnel.log; tail -8 /tmp/private-qa-backend.log
exit 1
