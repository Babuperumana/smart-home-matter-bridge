#!/usr/bin/env bash
# ==============================================================================
# Mosquitto Password Setup Script
# Creates /docker/mosquitto/config/passwd with proper ownership (1883:1883)
# and strict permissions (0700) required by eclipse-mosquitto:2.0.
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_DIR="${SCRIPT_DIR}/mosquitto/config"
PASSWD_FILE="${CONFIG_DIR}/passwd"

mkdir -p "${CONFIG_DIR}"

MQTT_USER="${1:-${MQTT_USERNAME:-}}"
MQTT_PASS="${2:-${MQTT_PASSWORD:-}}"

if [[ -z "${MQTT_USER}" ]]; then
  read -r -p "Enter MQTT Username [smarthome]: " MQTT_USER
  MQTT_USER="${MQTT_USER:-smarthome}"
fi

if [[ -z "${MQTT_PASS}" ]]; then
  read -r -s -p "Enter MQTT Password: " MQTT_PASS
  echo ""
  if [[ -z "${MQTT_PASS}" ]]; then
    echo "Error: Password cannot be empty." >&2
    exit 1
  fi
fi

echo "[*] Generating Mosquitto password file at ${PASSWD_FILE}..."

# Remove existing file cleanly before creating a fresh one
rm -f "${PASSWD_FILE}"
touch "${PASSWD_FILE}"

if command -v mosquitto_passwd >/dev/null 2>&1; then
  mosquitto_passwd -b "${PASSWD_FILE}" "${MQTT_USER}" "${MQTT_PASS}"
else
  docker run --rm \
    -v "${CONFIG_DIR}:/mosquitto/config" \
    eclipse-mosquitto:2.0 \
    mosquitto_passwd -b /mosquitto/config/passwd "${MQTT_USER}" "${MQTT_PASS}"
fi

# Mosquitto container runs as UID/GID 1883 and warns/fails on loose file perms
chmod 0700 "${PASSWD_FILE}"
if command -v chown >/dev/null 2>&1 && [[ "$(id -u)" -eq 0 ]]; then
  chown 1883:1883 "${PASSWD_FILE}"
else
  docker run --rm \
    -v "${CONFIG_DIR}:/mosquitto/config" \
    eclipse-mosquitto:2.0 \
    sh -c "chown 1883:1883 /mosquitto/config/passwd && chmod 0700 /mosquitto/config/passwd"
fi

echo "[+] Done! User '${MQTT_USER}' configured successfully."
echo "[*] Remember to set MQTT_USERNAME=${MQTT_USER} and the same MQTT_PASSWORD in your .env file."
