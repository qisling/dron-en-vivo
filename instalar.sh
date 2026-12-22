#!/bin/bash
# Instala o actualiza el servidor en Ubuntu o Debian. Se puede ejecutar más de una vez: conserva drones, links y claves.
#   sudo ./instalar.sh                      usa la dirección IP del servidor
#   sudo ./instalar.sh dron.midominio.cl    usa un dominio propio
set -euo pipefail
cd "$(dirname "$0")"
[ "$(id -u)" = 0 ] || { echo "Ejecútelo con sudo."; exit 1; }
export DEBIAN_FRONTEND=noninteractive

anterior() { [ -f .env ] && grep "^$1=" .env | cut -d= -f2- || true; }
DIRECCION="${1:-$(anterior DIRECCION)}"
CODIGO="${CODIGO_INSTALACION:-$(anterior CODIGO_INSTALACION)}"
[ -n "$CODIGO" ] || CODIGO="$(od -An -N5 -tx1 /dev/urandom | tr -d ' \n')"

# Servidores con poca memoria: 1 GB de respaldo en disco
if [ "$(awk '/MemTotal/{print $2}' /proc/meminfo)" -lt 1600000 ] && [ -z "$(swapon --show --noheadings)" ]; then
  fallocate -l 1G /respaldo.swap && chmod 600 /respaldo.swap && mkswap -q /respaldo.swap && swapon /respaldo.swap && echo '/respaldo.swap none swap sw 0 0' >> /etc/fstab
fi

# Puertas abiertas en el propio servidor (la red del proveedor se abre aparte, en su página)
for p in 80 443 1935; do
  if command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; then ufw allow "$p/tcp" >/dev/null; fi
  if command -v iptables >/dev/null && ! iptables -C INPUT -p tcp --dport "$p" -j ACCEPT 2>/dev/null; then iptables -I INPUT -p tcp --dport "$p" -j ACCEPT; fi
done
if [ -d /etc/iptables ] && ! command -v docker >/dev/null; then iptables-save > /etc/iptables/rules.v4; fi

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  for i in $(seq 1 30); do apt-get update -q && apt-get install -yq docker.io docker-compose-v2 curl && break; sleep 10; done
fi

if [ -z "$DIRECCION" ]; then
  for sitio in https://api.ipify.org https://checkip.amazonaws.com https://ifconfig.me/ip; do
    DIRECCION="$(curl -4fsS -m 10 "$sitio" 2>/dev/null | tr -d ' \r\n')" && [[ "$DIRECCION" =~ ^[0-9.]+$ ]] && break
    DIRECCION=""
  done
fi
[[ "$DIRECCION" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "No se pudo averiguar la dirección del servidor. Indíquela: sudo ./instalar.sh DIRECCION"; exit 1; }

if [[ "$DIRECCION" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  # Certificado para la dirección IP, sin dominio. El segundo nombre es un respaldo por si el primero no se emite.
  cat > Caddyfile <<FIN
{
	default_sni $DIRECCION
}
https://$DIRECCION {
	tls {
		issuer acme {
			profile shortlived
		}
	}
	reverse_proxy app:8080
}
https://${DIRECCION//./-}.sslip.io {
	reverse_proxy app:8080
}
FIN
else
  printf 'https://%s {\n\treverse_proxy app:8080\n}\n' "$DIRECCION" > Caddyfile
fi
(umask 077; printf 'DIRECCION=%s\nCODIGO_INSTALACION=%s\n' "$DIRECCION" "$CODIGO" > .env)

docker compose up -d --build --remove-orphans
docker compose restart caddy

echo
echo "Listo. Abra https://$DIRECCION/panel"
echo "Código de instalación: $CODIGO"
