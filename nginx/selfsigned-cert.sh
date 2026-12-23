#!/bin/sh
# Makes a self-signed certificate on first start so the game also runs over HTTPS
# (phones only expose the gyroscope to secure pages). Kept in a volume, so phones accept it once.
set -e
DIR=/etc/nginx/certs
if [ ! -s "$DIR/game.crt" ] || [ ! -s "$DIR/game.key" ]; then
  mkdir -p "$DIR"
  openssl req -x509 -nodes -newkey rsa:2048 -days 3650 -subj "/CN=sayap-rimba" \
    -keyout "$DIR/game.key" -out "$DIR/game.crt" 2>/dev/null
  echo "selfsigned-cert: created $DIR/game.crt"
fi
