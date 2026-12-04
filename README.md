# 🏠 Smart Home Automation & Matter Bridge System

![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-WAL%20Mode-003B57?style=flat-square&logo=sqlite&logoColor=white)
![MQTT](https://img.shields.io/badge/Mosquitto-TCP%201883%20%7C%20WSS%209001-3C5280?style=flat-square&logo=eclipsemosquitto&logoColor=white)
![Tasmota](https://img.shields.io/badge/Tasmota-ESP32--S3%20Matter%20%2B%20ESP8266-1FA3EC?style=flat-square)
![Docker](https://img.shields.io/badge/Coolify-Docker%20Compose-2496ED?style=flat-square&logo=docker&logoColor=white)

A complete, production-ready, self-hosted **Smart Home Automation Hub & Matter Bridge** running on **Raspberry Pi 5 (Coolify + Docker)**, integrating **ESP32-S3 (`tasmota32s3`)** for native **Google Home (Nest Mini) & Amazon Alexa** voice control, up to **20 scalable NodeMCU ESP8266 (`tasmota.bin`)** relay + capacitive touch nodes (80 switches), **Cloudflare Tunnel** remote access, and **WhatsApp / Telegram Bot** REST API control.

---

## 📐 System Architecture

![Smart Home & Matter Bridge System Architecture](docs/images/system-architecture.jpg)

### Instant Two-Way Sync Flow

```mermaid
sequenceDiagram
    participant Touch as TTP223 Touch / Wall
    participant ESP8266 as NodeMCU ESP8266
    participant MQTT as Mosquitto (1883/9001)
    participant Hub as Node.js Hub + SQLite
    participant UI as Web UI / WhatsApp Bot
    participant Matter as ESP32-S3 Matter Bridge
    participant Voice as Google Home / Alexa

    Touch->>ESP8266: Instant offline toggle (<1ms)
    ESP8266->>ESP8266: Save state to Flash (PowerOnState 3)
    ESP8266->>MQTT: stat/board1/POWER1 = ON
    MQTT->>Hub: Relay update event
    Hub->>UI: Socket.IO real-time update
    Hub->>MQTT: cmnd/matter_bridge/MtrUpdate {"Name":"b1_r1","Power":1}
    MQTT->>Matter: Update virtual Matter endpoint
    Matter->>Voice: Instant Matter attribute report

    Voice->>Matter: "Hey Google, turn off Living Room Light"
    Matter->>MQTT: stat/matter_bridge/RESULT (MtrReceived)
    MQTT->>Hub: Resolve matter_endpoint -> board1 CH1
    Hub->>MQTT: cmnd/board1/POWER1 = OFF
    MQTT->>ESP8266: Switch relay OFF & confirm
```

---

## 🖥️ Web Dashboard & Control Center (`iot.kaippulli.sbs`)

![Smart Home Hub Web Dashboard Preview](docs/images/dashboard-preview.jpg)

The responsive Dark/Light Web Dashboard (served via Express + Socket.IO) provides zero-latency control and live monitoring across 5 dedicated tabs:

| Tab | Capabilities & Functions |
| :--- | :--- |
| **1. Dashboard** | **Scenes & Master All-OFF Bar** (`Master All OFF`, `Away Mode (Keep Gate/Pump)`, custom Scenes), KPI counters, Room / Local / Remote filters, live search, per-board Online/Offline status, hardware Sync button, and 2-way tactile relay cards with inline Matter endpoint editing. |
| **2. Sensors & IR** | Live **PZEM-004T Energy Monitor** (`Voltage`, `Current`, `Power W`, `Today kWh` + power trend bars), **Water Tank Level Gauge** (`%` & `cm` + Auto-Cut-off toggle), and **ESP32-S3 IR Blaster** (AC/TV remotes + live `IrReceived` hex code learner). |
| **3. Device Manager** | Dynamically **Add, Edit, or Delete** local/remote ESP8266 boards without restarting Coolify or Mosquitto (auto-assigns free `b6_r1..b20_r4` Matter slots), plus **Auto Weekly `.dmp` Tasmota Config Backups** with one-click download. |
| **4. Schedules** | Visual **Cron Schedule Builder** (`node-cron` + SQLite persistence, IST `Asia/Kolkata` timezone) with quick presets, per-schedule enable/disable switches, and last-run tracking. |
| **5. API & Logs** | Interactive **REST API Tester** (live `cURL` generator + JSON response inspector), **Test Watchdog Alert** trigger, and real-time **Activity Logs** showing trigger source (`touch`, `matter`, `web`, `schedule`, `api`, `whatsapp`, `telegram`, `automation`). |

---

## ✨ Core & Add-On Features

### Core Automation & Matter Integration
- **Zero-Config Mosquitto Broker:** `eclipse-mosquitto:2.0` listens on TCP `1883` (home LAN) and WebSockets `9001` (Cloudflare Tunnel), auto-generating `/mosquitto/data/passwd` at startup from Coolify environment variables.
- **20-Board Plug-and-Play Scaling (80 Relays):** SQLite & backend reserve `b1_r1..b20_r4` out of the box. Start with 1–2 ESP8266 boards and add more anytime via UI without touching Coolify. Multi-bridge routing (`MATTER_BRIDGE_TOPICS=matter_bridge,matter_bridge_2,matter_bridge_3`) maps 8 boards (32 endpoints) per ESP32-S3 for rock-solid Google Home & Alexa stability.
- **Offline Reliability & Last-State Memory:** TTP223 capacitive touch sensors control relays directly on the NodeMCU (`SetOption114 0`) even without Wi-Fi or the Pi. `SaveState 1; SaveData 1; PowerOnState 3` (and EEPROM in remote WSS firmware) restores the exact last ON/OFF state after power outages.

### Smart Add-On Modules
- **Scenes & Master All-OFF / Away Mode:** Execute multi-switch scenes in one tap, or trigger `POST /api/control/all-off` (optionally excluding `pump` and `gate` icons).
- **Board Offline Watchdog & Webhook Alerts (`backend/watchdog.js`):** Fires delayed offline alerts (default 5 min grace period), online recovery notices, tank-full cut-off alerts, and high-power alerts to your external bot (`ALERT_WEBHOOK_URL`, e.g., `bot.kaippulli.sbs`).
- **Water Tank Auto Cut-off (`SR04` / `VL53L0X`):** Converts ultrasonic/ToF distance into tank fill `%` and automatically shuts OFF the water pump relay when threshold (e.g., `95%`) is reached.
- **Energy Monitoring (`PZEM-004T`):** Captures `tele/+/SENSOR` `ENERGY` telemetry into SQLite and alerts if wattage exceeds your configured threshold.
- **Weekly Auto Tasmota Backups (`backend/backups.js`):** Downloads `.dmp` config backups from LAN boards every Sunday at 03:00 AM (`AUTO_BACKUP_CRON`) into `/app/data/backups`, pruning to the latest 5 per board.
- **ESP32-S3 IR Blaster (`IRsend` / `IRhvac` / `IrReceived`):** Control legacy AC & TV units from the dashboard and capture new remote hex codes live via MQTT.

---

## 🔌 Hardware Pinout & Wiring (`NodeMCU ESP8266 CH340`)

![NodeMCU ESP8266 4-Relay + 4x TTP223 Wiring Schematic](docs/images/esp8266-wiring-diagram.svg)

| Function | NodeMCU Pin | ESP8266 GPIO | Tasmota Component (ID) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Relay 1** | `D1` | `GPIO5` | `Relay_i1` (`256`) / `Relay1` (`224`) | Boot-safe |
| **Relay 2** | `D2` | `GPIO4` | `Relay_i2` (`257`) / `Relay2` (`225`) | Boot-safe |
| **Relay 3** | `D5` | `GPIO14` | `Relay_i3` (`258`) / `Relay3` (`226`) | Boot-safe |
| **Relay 4** | `D6` | `GPIO12` | `Relay_i4` (`259`) / `Relay4` (`227`) | Boot-safe |
| **Touch 1 (CH1)** | `D7` | `GPIO13` | `Switch_n1` (`192`) | `SwitchMode1 3` |
| **Touch 2 (CH2)** | `D3` | `GPIO0` | `Switch_n2` (`193`) | **Bridge TTP223 Pad A** (Boot-safe Active-LOW) |
| **Touch 3 (CH3)** | `D4` | `GPIO2` | `Switch_n3` (`194`) | **Bridge TTP223 Pad A** (Boot-safe Active-LOW) |
| **Touch 4 (CH4)** | `D0` | `GPIO16` | `Switch_n4` (`195`) | `Switch_n` disables pull-up cleanly |

> Full wiring notes & power supply decoupling tips: [tasmota-configs/pinout-wiring-guide.md](tasmota-configs/pinout-wiring-guide.md)

---

## 🔐 Security Architecture

- **Authentication & Brute-Force Protection:** All `/api/*` routes (except public `/api/health`) and Socket.IO connections enforce constant-time `crypto.timingSafeEqual` key checks via headers/handshake `auth` only (query-string `api_key` disabled to prevent log leaks), paired with per-IP rate limiting (`120 req/min`) and a 15-minute lockout after 15 failed `401` attempts.
- **Strict CSP & Input Validation:** Helmet enforces `script-src 'self'` CSP, validates `MATTER_BRIDGE_URL` protocol (`http:`/`https:`), and strictly validates MQTT topic formats, relay/scene IDs, and numeric rule thresholds.
- **SSRF Prevention:** Automated Tasmota `.dmp` backup downloads strictly validate RFC1918 private LAN IPv4 addresses (`10.x`, `172.16-31.x`, `192.168.x`) and disable HTTP redirects (`redirect: 'error'`).
- **Least-Privilege Container:** The Node.js hub runs as non-root `USER node` inside Alpine Linux.

---

## 📡 Unified REST API Reference

All protected requests require header `x-api-key: <YOUR_API_KEY>`.

| Method & Endpoint | Purpose |
| :--- | :--- |
| `GET /api/health` | Public Docker/Coolify healthcheck (`mqttConnected`, board counts, uptime) |
| `GET /api/status` | Full live snapshot of rooms, boards, relays, Matter slots (`?room=`, `?topic=`) |
| `POST /api/control` | Control switch by `{ relay_id, state }`, `{ topic, channel, state }`, or `{ matter_endpoint, state }` |
| `POST /api/control/all-off` | Master All-OFF / Away mode (`{ exclude_icons: ["pump", "gate"] }`) |
| `GET/POST /api/scenes` | List or create custom multi-switch scenes |
| `POST /api/scenes/:id/execute` | Execute a saved scene |
| `GET/POST/PUT/DELETE /api/devices` | Dynamic board management without server restart |
| `PUT /api/relays/:id` | Rename switch, change icon, or remap Matter endpoint |
| `GET/POST/PUT/DELETE /api/schedules` | Dynamic `node-cron` schedule management |
| `GET /api/sensors` & `PUT /api/automation/:id` | Energy/Water Tank telemetry + Tank Auto-Cut-off & High-Power rules |
| `GET/POST/PUT/DELETE /api/ir` & `POST /api/ir/:id/send` | ESP32-S3 IR remote profiles & transmission |
| `GET /api/backups`, `POST /api/backups/run`, `GET /api/backups/download/:file` | List, trigger, or download `.dmp` Tasmota backups |
| `POST /api/alerts/test` & `GET /api/logs` | Trigger test Watchdog alert & view recent activity logs |

---

## 🚀 Quick Deployment (Coolify + Cloudflare Tunnel)

### 1. Cloudflare Tunnel Routes (`raspberry`)
| Subdomain | Service Target | Purpose |
| :--- | :--- | :--- |
| `iot.kaippulli.sbs` | `http://localhost:80` | Web Dashboard & REST API (via Coolify Traefik; add Cloudflare Access bypass for `api/*`) |
| `matter.kaippulli.sbs` | `http://<ESP32_S3_LAN_IP>:80` | Remote ESP32-S3 Tasmota Admin Console *(protect with Cloudflare Access + `WebPassword`)* |
| `mqtt.kaippulli.sbs` | `http://localhost:80` | Mosquitto WebSockets `9001` (`wss://`) for external Wi-Fi nodes |

### 2. Coolify Setup (`https://coolify.kaippulli.sbs`)
1. Push this repository to GitHub.
2. Add a **Docker Compose** resource in Coolify:
   - **Base Directory:** `/`
   - **Docker Compose Location:** `/docker/docker-compose.yml`
3. Assign Domains:
   - `smart-home-hub` -> `https://iot.kaippulli.sbs:3000`
   - `mosquitto` -> `https://mqtt.kaippulli.sbs:9001`
4. Configure Environment Variables (see [docker/.env.example](docker/.env.example)):
   - `TZ=Asia/Kolkata`, `MQTT_USERNAME`, `MQTT_PASSWORD`, `API_KEY` (`openssl rand -hex 24`), `CORS_ORIGIN=https://iot.kaippulli.sbs`, plus optional `MATTER_BRIDGE_URL`, `MATTER_BRIDGE_TOPICS`, and `ALERT_WEBHOOK_URL`.
5. Click **Deploy**!

---

## 📂 Project Documentation & Configs

- **Coolify & Cloudflare Tunnel Guide:** [docs/COOLIFY_AND_CLOUDFLARE_SETUP.md](docs/COOLIFY_AND_CLOUDFLARE_SETUP.md)
- **Google Home & Alexa Matter Pairing:** [docs/GOOGLE_HOME_ALEXA_PAIRING.md](docs/GOOGLE_HOME_ALEXA_PAIRING.md)
- **WhatsApp (Baileys) & Telegram Bot Examples:** [docs/WHATSAPP_TELEGRAM_API_EXAMPLES.md](docs/WHATSAPP_TELEGRAM_API_EXAMPLES.md)
- **ESP32-S3 Matter Bridge Commands:** [tasmota-configs/esp32-s3-matter-bridge-commands.txt](tasmota-configs/esp32-s3-matter-bridge-commands.txt)
- **ESP8266 Tasmota Backlog Templates:** [tasmota-configs/esp8266-slave-backlog-commands.txt](tasmota-configs/esp8266-slave-backlog-commands.txt)
- **NodeMCU + TTP223 Wiring Guide:** [tasmota-configs/pinout-wiring-guide.md](tasmota-configs/pinout-wiring-guide.md)
- **Remote ESP8266 WSS Firmware:** [tasmota-configs/remote-esp8266-wss.ino](tasmota-configs/remote-esp8266-wss.ino)
