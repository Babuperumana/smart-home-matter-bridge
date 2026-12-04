/*
 * ============================================================================
 * Remote ESP8266 (NodeMCU CH340) MQTT-over-WSS (Cloudflare Tunnel) Firmware
 * ============================================================================
 * Use this firmware ONLY for an external ESP8266 located outside your home LAN
 * when you want zero router port-forwarding via Cloudflare Tunnel:
 *   External ESP8266 -> wss://mqtt.kaippulli.sbs:443 -> cloudflared -> mosquitto:9001
 *
 * Pinout matches the Tasmota boards 100%:
 *   Relays : D1 (GPIO5), D2 (GPIO4), D5 (GPIO14), D6 (GPIO12) [Active-LOW]
 *   Touch  : D7 (GPIO13), D3 (GPIO0), D4 (GPIO2), D0 (GPIO16) [Pad A bridged / Active-LOW]
 *
 * Libraries required in Arduino IDE / PlatformIO:
 *   - WebSockets by Markus Sattler (WebSocketsClient)
 *   - ArduinoJson (v6/v7) - optional, simple string parsing used below
 *
 * Protocol: MQTT 3.1.1 over Secure WebSocket ("mqtt" subprotocol)
 * Compatible 100% with Tasmota topics:
 *   Subscribes: cmnd/<BOARD_TOPIC>/POWER1..4, cmnd/<BOARD_TOPIC>/State
 *   Publishes : stat/<BOARD_TOPIC>/POWER1..4, tele/<BOARD_TOPIC>/LWT (retained)
 * ============================================================================
 */

#include <ESP8266WiFi.h>
#include <WebSocketsClient.h>
#include <EEPROM.h>
#include <vector>

// -------------------- USER CONFIGURATION --------------------
const char* WIFI_SSID     = "REMOTE_WIFI_SSID";
const char* WIFI_PASS     = "REMOTE_WIFI_PASSWORD";

const char* WSS_HOST      = "mqtt.kaippulli.sbs";
const uint16_t WSS_PORT   = 443;
const char* WSS_PATH      = "/";

const char* MQTT_USER     = "smarthome";
const char* MQTT_PASS     = "ChangeMeToAStrongPassword123!";
const char* BOARD_TOPIC   = "board5"; // Must match mqtt_topic in Dashboard

// Set true for standard Active-LOW optocoupler relay modules
const bool RELAY_ACTIVE_LOW = true;
// Set true if TTP223 Pad A is bridged (Active-LOW, boot-safe on D3/D4)
const bool TOUCH_ACTIVE_LOW = true;
// ------------------------------------------------------------

const uint8_t RELAY_PINS[4] = { 5, 4, 14, 12 };  // D1, D2, D5, D6
const uint8_t TOUCH_PINS[4] = { 13, 0, 2, 16 };  // D7, D3, D4, D0

bool relayStates[4] = { false, false, false, false };
bool lastTouchReading[4] = { true, true, true, true };
unsigned long lastDebounceMs[4] = { 0, 0, 0, 0 };
const unsigned long DEBOUNCE_DELAY = 50;

WebSocketsClient webSocket;
bool wsConnected = false;
bool mqttConnected = false;
unsigned long lastPingMs = 0;
uint16_t packetIdCounter = 1;

// EEPROM magic byte to restore last ON/OFF state across power cuts
const uint8_t EEPROM_MAGIC = 0xA5;

void saveRelayStatesToEeprom() {
  uint8_t mask = 0;
  for (uint8_t i = 0; i < 4; i++) {
    if (relayStates[i]) mask |= (1 << i);
  }
  EEPROM.write(0, EEPROM_MAGIC);
  EEPROM.write(1, mask);
  EEPROM.commit();
}

void applyRelayPin(uint8_t idx, bool isOn, bool persist = true) {
  relayStates[idx] = isOn;
  uint8_t level = RELAY_ACTIVE_LOW ? (isOn ? LOW : HIGH) : (isOn ? HIGH : LOW);
  digitalWrite(RELAY_PINS[idx], level);
  if (persist) {
    saveRelayStatesToEeprom();
  }
}

// Minimal MQTT 3.1.1 Remaining-Length encoder
void encodeRemainingLength(std::vector<uint8_t>& buf, size_t len) {
  do {
    uint8_t byteVal = len % 128;
    len /= 128;
    if (len > 0) byteVal |= 0x80;
    buf.push_back(byteVal);
  } while (len > 0);
}

void appendString(std::vector<uint8_t>& buf, const String& s) {
  uint16_t len = s.length();
  buf.push_back((len >> 8) & 0xFF);
  buf.push_back(len & 0xFF);
  for (uint16_t i = 0; i < len; i++) {
    buf.push_back((uint8_t)s[i]);
  }
}

void sendMqttConnect() {
  String clientId = String("remote-") + BOARD_TOPIC + "-" + String(ESP.getChipId(), HEX);
  String willTopic = String("tele/") + BOARD_TOPIC + "/LWT";
  String willMsg = "Offline";

  std::vector<uint8_t> vh;
  appendString(vh, "MQTT");
  vh.push_back(0x04); // MQTT 3.1.1
  // Flags: CleanSession(1) | WillFlag(1) | WillQoS(0) | WillRetain(1) | User(1) | Pass(1) = 0xE6
  vh.push_back(0xE6);
  vh.push_back(0x00);
  vh.push_back(30);   // Keepalive 30s

  appendString(vh, clientId);
  appendString(vh, willTopic);
  appendString(vh, willMsg);
  appendString(vh, MQTT_USER);
  appendString(vh, MQTT_PASS);

  std::vector<uint8_t> pkt;
  pkt.push_back(0x10); // CONNECT
  encodeRemainingLength(pkt, vh.size());
  pkt.insert(pkt.end(), vh.begin(), vh.end());
  webSocket.sendBIN(pkt.data(), pkt.size());
}

void sendMqttPublish(const String& topic, const String& payload, bool retained = false) {
  if (!mqttConnected) return;
  std::vector<uint8_t> body;
  appendString(body, topic);
  for (size_t i = 0; i < payload.length(); i++) {
    body.push_back((uint8_t)payload[i]);
  }

  std::vector<uint8_t> pkt;
  pkt.push_back(retained ? 0x31 : 0x30); // PUBLISH QoS 0
  encodeRemainingLength(pkt, body.size());
  pkt.insert(pkt.end(), body.begin(), body.end());
  webSocket.sendBIN(pkt.data(), pkt.size());
}

void sendMqttSubscribe(const String& topicFilter) {
  uint16_t pid = packetIdCounter++;
  std::vector<uint8_t> body;
  body.push_back((pid >> 8) & 0xFF);
  body.push_back(pid & 0xFF);
  appendString(body, topicFilter);
  body.push_back(0x00); // QoS 0

  std::vector<uint8_t> pkt;
  pkt.push_back(0x82); // SUBSCRIBE
  encodeRemainingLength(pkt, body.size());
  pkt.insert(pkt.end(), body.begin(), body.end());
  webSocket.sendBIN(pkt.data(), pkt.size());
}

void sendMqttPing() {
  uint8_t ping[2] = { 0xC0, 0x00 };
  webSocket.sendBIN(ping, 2);
}

void publishPowerState(uint8_t idx) {
  String topic = String("stat/") + BOARD_TOPIC + "/POWER" + String(idx + 1);
  sendMqttPublish(topic, relayStates[idx] ? "ON" : "OFF", false);
}

void handleIncomingMqttPublish(const uint8_t* data, size_t len) {
  if (len < 4) return;
  size_t pos = 1;
  uint32_t multiplier = 1;
  uint32_t remLen = 0;
  uint8_t encodedByte;
  do {
    if (pos >= len) return;
    encodedByte = data[pos++];
    remLen += (encodedByte & 127) * multiplier;
    multiplier *= 128;
  } while ((encodedByte & 128) != 0);

  if (pos + 2 > len) return;
  uint16_t topicLen = (data[pos] << 8) | data[pos + 1];
  pos += 2;
  if (pos + topicLen > len) return;

  String topic;
  for (uint16_t i = 0; i < topicLen; i++) topic += (char)data[pos + i];
  pos += topicLen;

  // Skip Packet ID if QoS > 0
  if ((data[0] & 0x06) != 0) {
    if (pos + 2 > len) return;
    pos += 2;
  }

  String payload;
  while (pos < len) payload += (char)data[pos++];
  payload.trim();
  payload.toUpperCase();

  String prefix = String("cmnd/") + BOARD_TOPIC + "/";
  if (!topic.startsWith(prefix)) return;
  String cmd = topic.substring(prefix.length());

  if (cmd == "State") {
    for (uint8_t i = 0; i < 4; i++) publishPowerState(i);
    return;
  }

  if (cmd.startsWith("POWER")) {
    int ch = cmd.length() > 5 ? cmd.substring(5).toInt() : 1;
    if (ch < 1 || ch > 4) return;
    uint8_t idx = ch - 1;

    bool nextState = relayStates[idx];
    if (payload == "ON" || payload == "1") nextState = true;
    else if (payload == "OFF" || payload == "0") nextState = false;
    else if (payload == "TOGGLE" || payload == "2") nextState = !relayStates[idx];

    applyRelayPin(idx, nextState);
    publishPowerState(idx);
  }
}

void onWebSocketEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_DISCONNECTED:
      wsConnected = false;
      mqttConnected = false;
      Serial.println("[WSS] Disconnected");
      break;

    case WStype_CONNECTED:
      wsConnected = true;
      Serial.println("[WSS] Connected, sending MQTT CONNECT...");
      sendMqttConnect();
      break;

    case WStype_BIN:
      if (length >= 2) {
        uint8_t pktType = payload[0] & 0xF0;
        if (pktType == 0x20 && length >= 4 && payload[3] == 0x00) {
          mqttConnected = true;
          Serial.println("[MQTT] Authenticated!");
          sendMqttPublish(String("tele/") + BOARD_TOPIC + "/LWT", "Online", true);
          sendMqttSubscribe(String("cmnd/") + BOARD_TOPIC + "/#");
          for (uint8_t i = 0; i < 4; i++) publishPowerState(i);
        } else if (pktType == 0x30) {
          handleIncomingMqttPublish(payload, length);
        }
      }
      break;

    default:
      break;
  }
}

void setup() {
  Serial.begin(115200);
  EEPROM.begin(16);

  uint8_t savedMask = 0;
  if (EEPROM.read(0) == EEPROM_MAGIC) {
    savedMask = EEPROM.read(1);
  }

  for (uint8_t i = 0; i < 4; i++) {
    pinMode(RELAY_PINS[i], OUTPUT);
    bool restored = (savedMask & (1 << i)) != 0;
    applyRelayPin(i, restored, false);
    pinMode(TOUCH_PINS[i], INPUT);
    lastTouchReading[i] = digitalRead(TOUCH_PINS[i]);
  }

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("Connecting WiFi");
  while (WiFi.status() != WL_CONNECTED) {
    delay(400);
    Serial.print(".");
  }
  Serial.println("\nWiFi Connected: " + WiFi.localIP().toString());

  // Use Cloudflare SSL (skip cert pinning or replace with root CA in production)
  webSocket.beginSSL(WSS_HOST, WSS_PORT, WSS_PATH, "", "mqtt");
  webSocket.onEvent(onWebSocketEvent);
  webSocket.setReconnectInterval(3000);
}

void loop() {
  webSocket.loop();

  // Keepalive MQTT ping every 20 seconds
  if (mqttConnected && millis() - lastPingMs > 20000) {
    lastPingMs = millis();
    sendMqttPing();
  }

  // Instant local TTP223 capacitive touch handling (works even offline!)
  for (uint8_t i = 0; i < 4; i++) {
    bool reading = digitalRead(TOUCH_PINS[i]);
    if (reading != lastTouchReading[i] && (millis() - lastDebounceMs[i]) > DEBOUNCE_DELAY) {
      lastDebounceMs[i] = millis();
      lastTouchReading[i] = reading;

      bool touched = TOUCH_ACTIVE_LOW ? (reading == LOW) : (reading == HIGH);
      if (touched) {
        applyRelayPin(i, !relayStates[i]);
        publishPowerState(i);
      }
    }
  }
}
