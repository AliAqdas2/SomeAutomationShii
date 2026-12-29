#!/usr/bin/env bash
# First install and every update: ./deploy.sh automation.yourdomain.com
set -euo pipefail
cd "$(dirname "$0")"
docker compose version >/dev/null 2>&1 || { echo "Docker with the compose plugin is needed."; exit 1; }
domain="${1:-}"
touch .env

# Find Caddy. In a container it must share a network with the app; on the host it uses a local port.
caddy=$(docker ps --format '{{.Names}} {{.Image}}' | awk 'tolower($0) ~ /caddy/ {print $1; exit}' || true)
target="127.0.0.1:$(sed -n 's/^HOST_PORT=//p' .env | tail -1 | grep . || echo 3100)"
port="${target##*:}"
if [ -n "$caddy" ]; then
  if ! grep -q '^CADDY_NETWORK=' .env; then
    net=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}' "$caddy" | grep . | head -1 || true)
    case "$net" in
      host) ;;
      bridge|none|"")
        echo "Caddy ($caddy) is not on a shared Docker network. Run these two lines, then ./deploy.sh again:"
        echo "  docker network create web"
        echo "  docker network connect web $caddy && echo CADDY_NETWORK=web >> .env"
        exit 1 ;;
      *) printf 'CADDY_NETWORK=%s\n' "$net" >> .env ;;
    esac
  fi
  if grep -q '^CADDY_NETWORK=' .env; then
    grep -q '^COMPOSE_FILE=' .env || echo 'COMPOSE_FILE=docker-compose.yml:deploy/network.yml' >> .env
    target="heyteam-automation:3000"
  fi
fi

docker compose up -d --build

printf 'Waiting for the app'
for i in $(seq 60); do
  curl -fs "http://127.0.0.1:$port/healthz" >/dev/null 2>&1 && break
  if [ "$i" = 60 ]; then echo; docker compose logs --tail 40 app; echo "The app did not start. The reason is above."; exit 1; fi
  printf '.'; sleep 2
done
echo ' running.'

echo
echo "Caddy: if you have not already, add this to your Caddyfile and reload Caddy:"
echo
echo "  ${domain:-automation.yourdomain.com} {"
echo "    encode zstd gzip"
echo "    reverse_proxy $target"
echo "  }"
echo
if curl -fs "http://127.0.0.1:$port/api/setup" | grep -q '"needed":true'; then
  code=$(docker compose logs --no-log-prefix app | sed -n 's/^.*Setup code: //p' | tail -1 | tr -d '\r')
  echo "Then finish in your browser: https://${domain:-automation.yourdomain.com}/#code=$code"
  echo "Setup code: $code"
else
  echo "Then sign in at https://${domain:-automation.yourdomain.com}. Any existing settings and data are unchanged."
fi
