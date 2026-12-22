#!/bin/bash
cd "$(dirname "$0")" || exit 1
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"
if ! command -v node >/dev/null; then
  echo "Falta Node.js, que es gratuito. Se abre su página: instálelo y vuelva a abrir este archivo."
  open https://nodejs.org/es/download
  exit 1
fi
if [ ! -d node_modules/ws ]; then
  echo "Preparando el programa, solo la primera vez..."
  npm ci --omit=dev || { echo "No se pudo preparar. Revise su conexión a internet."; exit 1; }
fi
exec caffeinate -i node servidor/computador.js
