#!/bin/sh
set -e

mkdir -p /mosquitto/data /mosquitto/log

if [ -n "${MQTT_USERNAME}" ] && [ -n "${MQTT_PASSWORD}" ]; then
  mosquitto_passwd -b -c /mosquitto/data/passwd "${MQTT_USERNAME}" "${MQTT_PASSWORD}"
elif [ ! -f /mosquitto/data/passwd ]; then
  mosquitto_passwd -b -c /mosquitto/data/passwd "smarthome" "changeme_strong_password"
fi

chown -R 1883:1883 /mosquitto/data /mosquitto/log
chmod 0700 /mosquitto/data/passwd

exec /docker-entrypoint.sh /usr/sbin/mosquitto -c /mosquitto/config/mosquitto.conf
