FROM eclipse-mosquitto:2.0

COPY mosquitto/config/mosquitto.conf /mosquitto/config/mosquitto.conf
COPY mosquitto/entrypoint.sh /usr/local/bin/mosquitto-init.sh
RUN chmod +x /usr/local/bin/mosquitto-init.sh

ENTRYPOINT ["/usr/local/bin/mosquitto-init.sh"]
