#!/bin/sh
set -eu
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PROJECT_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
AC_IP=${HISENSE_TEST_AC_IP:-192.168.1.50}
INTERFACE=$(route -n get "$AC_IP" | awk '/interface:/{print $2; exit}')
if [ -z "$INTERFACE" ]; then
  echo "Could not find the Mac network route to $AC_IP" >&2
  exit 1
fi
export HISENSE_CALLBACK_ADDRESS
HISENSE_CALLBACK_ADDRESS=$(ipconfig getifaddr "$INTERFACE")
if [ -z "$HISENSE_CALLBACK_ADDRESS" ]; then
  echo "Could not find the Mac LAN address on $INTERFACE" >&2
  exit 1
fi
echo "Using $HISENSE_CALLBACK_ADDRESS for the local callback"
docker compose -p homebridge-local-test -f "$SCRIPT_DIR/docker-compose.yml" up -d --build
docker exec homebridge-hisense-local-test mkdir -p /homebridge/plugins/homebridge-hisense-aircon
docker cp "$PROJECT_DIR/package.json" "$PROJECT_DIR/README.md" "$PROJECT_DIR/LICENSE" "$PROJECT_DIR/config.schema.json" "$PROJECT_DIR/index.js" "$PROJECT_DIR/lib" "$PROJECT_DIR/homebridge-ui" homebridge-hisense-local-test:/homebridge/plugins/homebridge-hisense-aircon/
docker cp "$SCRIPT_DIR/homebridge-package.json" homebridge-hisense-local-test:/homebridge/package.json
docker exec homebridge-hisense-local-test npm install --prefix /homebridge --omit=dev --no-audit --no-fund
docker restart homebridge-hisense-local-test
