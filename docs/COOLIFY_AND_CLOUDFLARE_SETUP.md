# Coolify, Raspberry Pi 5 & Cloudflare Tunnel Setup (`kaippulli.sbs`)

ഈ ഗൈഡ് നിങ്ങളുടെ നിലവിലുള്ള **Raspberry Pi 5 Coolify Server** (`coolify.kaippulli.sbs`), **Cloudflare Tunnel (`raspberry`)**, പുതിയ routes ആയ **`iot.kaippulli.sbs`**, **`matter.kaippulli.sbs`**, **`mqtt.kaippulli.sbs`** എന്നിവയ്‌ക്കായി പ്രത്യേകം തയ്യാറാക്കിയതാണ്.

---

## ഭാഗം 1: Cloudflare Tunnel (`raspberry`) Route Verification

നിങ്ങളുടെ Cloudflare Tunnel screenshot പ്രകാരം മറ്റ് Coolify ആപ്പുകൾ (`panchang.kaippulli.sbs`, `bot.kaippulli.sbs`, `ha.kaippulli.sbs`) എല്ലാം **`http://localhost:80`** (Coolify-യുടെ Traefik Reverse Proxy) വഴിയാണ് route ചെയ്യുന്നത്.

അതിനാൽ **Cloudflare Zero Trust -> Tunnels -> `raspberry` -> Routes** പേജിൽ താഴെ പറയുന്ന മൂന്ന് routes ഉറപ്പാക്കുക:

1. **Web Dashboard & REST API (`iot.kaippulli.sbs`):**
   - **Hostname:** `iot.kaippulli.sbs`
   - **Service Type:** `HTTP`
   - **URL:** `localhost:80` *(Coolify Traefik വഴി auto-route ചെയ്യാൻ — നിങ്ങൾ `localhost:3000` ആണ് നൽകിയതെങ്കിൽ അതും നേരിട്ട് പ്രവർത്തിക്കും, പക്ഷേ `localhost:80` ആണ് മറ്റ് Coolify ആപ്പുകളുമായി ഒത്തുപോകുന്ന വഴി)*.

2. **ESP32-S3 Tasmota Matter Bridge Web UI (`matter.kaippulli.sbs`):**
   - **Hostname:** `matter.kaippulli.sbs` *(നിങ്ങൾ ഇപ്പോൾ ചേർത്ത route)*
   - **Service Type:** `HTTP`
   - **URL:** `<ESP32_S3_LAN_IP>:80` *(ഉദാ: `192.168.1.60:80` — റൂട്ടറിൽ ESP32-S3-ന് Static IP / DHCP Reservation നൽകുക)*.
   - **ഉപയോഗം:** പുറത്തുനിന്ന് Tasmota Console, Matter Endpoints, Status എന്നിവ പരിശോധിക്കാൻ. *(Google Home / Alexa voice pairing പ്രാദേശിക Wi-Fi-യിലെ IPv6/mDNS വഴിയാണ് നടക്കുന്നത്).*

3. **MQTT over WebSockets (`mqtt.kaippulli.sbs`) — External ESP8266 Node-നു വേണ്ടി:**
   - **Add a route** ക്ലിക്ക് ചെയ്ത് താഴെ പറയുന്നവ ചേർക്കുക:
   - **Subdomain:** `mqtt` | **Domain:** `kaippulli.sbs` (`mqtt.kaippulli.sbs`)
   - **Service Type:** `HTTP` *(Cloudflare Tunnel സ്വയം `wss://` upgrade ചെയ്യും)*
   - **URL:** `localhost:80` *(Coolify-യിൽ Traefik വഴി 9001-ലേക്ക് route ചെയ്യാൻ)* അല്ലെങ്കിൽ `localhost:9001` *(നേരിട്ട് Mosquitto WebSocket port-ലേക്ക്)*.
   - **Cloudflare Dashboard -> Network -> WebSockets** `ON` ആണെന്ന് ഉറപ്പാക്കുക.

---

## ഭാഗം 2: Existing Coolify Server-ൽ MQTT + Smart Home Hub Install ചെയ്യുന്ന വിധം

ഞങ്ങളുടെ `docker/docker-compose.yml` ഇപ്പോൾ **100% Coolify-ready** ആണ് — `MQTT_USERNAME`, `MQTT_PASSWORD` എന്നിവയിൽ നിന്ന് Mosquitto കണ്ടെയ്‌നർ തുടങ്ങുമ്പോൾ തന്നെ `/mosquitto/data/passwd` സ്വയം നിർമ്മിക്കും (SSH വഴി manual password script ഓടിക്കേണ്ടതില്ല!).

### Step 1: പ്രോജക്റ്റ് Git Repository-ലേക്ക് Push ചെയ്യുക
```bash
cd /home/babu/Desktop/Projects/smart-home-matter-bridge
git init
git add .
git commit -m "Initial Smart Home Matter Bridge & Mosquitto Hub"
# നിങ്ങളുടെ GitHub / Gitea repo-യിലേക്ക് push ചെയ്യുക
```

### Step 2: Coolify-യിൽ Resource Add ചെയ്യുക
1. **`https://coolify.kaippulli.sbs`** തുറക്കുക.
2. നിങ്ങളുടെ Project -> Environment -> **`+ Add New Resource`** -> **Git Repository (Public or Private)** -> **Docker Compose** Build Pack തിരഞ്ഞെടുക്കുക.
3. Settings നൽകുക:
   - **Base Directory:** `/`
   - **Docker Compose Location:** `/docker/docker-compose.yml`
4. **Services & Domains** ഭാഗത്ത്:
   - **`smart-home-hub`** സർവീസിന് Domain നൽകുക:
     ```text
     https://iot.kaippulli.sbs:3000
     ```
     *(അവസാനത്തെ `:3000` നൽകുന്നത് Coolify Traefik-നോട് container port `3000` ആണെന്ന് കൃത്യമായി പറയാൻ വേണ്ടിയാണ്!)*
   - **`mosquitto`** സർവീസിന് (നിങ്ങൾ `mqtt.kaippulli.sbs` -> `http://localhost:80` ആണ് Cloudflare-ൽ നൽകിയതെങ്കിൽ) Domain നൽകുക:
     ```text
     https://mqtt.kaippulli.sbs:9001
     ```
     *(Cloudflare-ൽ `localhost:9001` നേരിട്ടാണ് നൽകിയതെങ്കിൽ Coolify-യിൽ mosquitto-ക്ക് domain നൽകേണ്ടതില്ല).*
   - *(Note: Port `3000` നിങ്ങളുടെ Pi-യിൽ മറ്റൊരു Coolify ആപ്പ് ഇതിനകം ഉപയോഗിക്കുന്നുണ്ടെങ്കിൽ, Environment Variables-ൽ `HUB_HOST_PORT=3005` പോലെ മറ്റൊരു പോർട്ട് നൽകുക — `iot.kaippulli.sbs` Traefik വഴി സാധാരണ പോലെ പ്രവർത്തിക്കും!).*

### Step 3: Coolify Environment Variables നൽകുക
Coolify-യിലെ **Environment Variables** ടാബിൽ ഇവ ചേർക്കുക:

```env
TZ=Asia/Kolkata
HUB_HOST_PORT=3000
MQTT_TCP_PORT=1883
MQTT_WS_PORT=9001
MQTT_USERNAME=smarthome
MQTT_PASSWORD=YourStrongMqttPassword123!
MATTER_BRIDGE_TOPIC=matter_bridge
API_KEY=ReplaceWithYourGenerated48CharHexKey
CORS_ORIGIN=https://iot.kaippulli.sbs
```

(`API_KEY` generate ചെയ്യാൻ Pi-യിൽ `openssl rand -hex 24` റൺ ചെയ്യുക).

### Step 4: Deploy & Verify
1. മുകളിലുള്ള **Deploy** ബട്ടൺ അമർത്തുക.
2. **Deploy Logs** പരിശോധിക്കുക:
   - `mosquitto` healthcheck healthy ആയ ശേഷം `smart-home-hub` start ആകും.
   - ബ്രൗസറിൽ `https://iot.kaippulli.sbs` തുറക്കുക -> `API Key` മോഡലിൽ നിങ്ങളുടെ `API_KEY` നൽകുക -> **MQTT Connected** & **Live Sync ON** കാണാം!

> **LAN Ports Check (ESP8266 & ESP32-S3-ന് വേണ്ടി):**
> Home LAN-ലെ Tasmota ബോർഡുകൾക്ക് Pi 5-ന്റെ LAN IP-യിൽ `1883` port ലഭ്യമായിരിക്കണം. UFW firewall ഉണ്ടെങ്കിൽ:
> ```bash
> sudo ufw allow from 192.168.0.0/16 to any port 1883 proto tcp
> ```

---

## ഭാഗം 3: Cloudflare Access (Zero Trust) + Bot API Bypass

`https://iot.kaippulli.sbs`, `https://matter.kaippulli.sbs` എന്നിവ പൊതുവായി തുറക്കാതെ സുരക്ഷിതമാക്കാൻ:
1. **Cloudflare Zero Trust -> Access -> Applications -> Self-hosted:**
   - **App 1:** `iot.kaippulli.sbs` -> **Allow** (നിങ്ങളുടെ Email OTP / Google login).
   - **App 2 (Bot Bypass):** `iot.kaippulli.sbs`, Path: `api/*` -> Action: **Bypass** (നിങ്ങളുടെ `bot.kaippulli.sbs` അല്ലെങ്കിൽ പുറത്തുള്ള WhatsApp/Telegram Bot `/api/control`, `/api/status` വിളിക്കുമ്പോൾ `x-api-key` header വഴി Node.js backend സ്വയം auth ചെയ്യും).
   - **App 3 (അതീവ നിർബന്ധം!):** `matter.kaippulli.sbs` -> **Allow** (നിങ്ങളുടെ Email OTP / Google login മാത്രം). *Tasmota Web UI-ക്ക് default ആയി password ഇല്ലാത്തതിനാൽ Cloudflare Access + Tasmota `WebPassword` നിർബന്ധമായും നൽകണം.*

---

## ഭാഗം 4: External ESP8266 (പുറത്തുള്ള Wi-Fi) കണക്റ്റ് ചെയ്യാൻ

1. Cloudflare Tunnel `raspberry`-ൽ **`mqtt.kaippulli.sbs`** route (`9001`) ചേർത്ത ശേഷം,
2. [`remote-esp8266-wss.ino`](../tasmota-configs/remote-esp8266-wss.ino) തുറന്ന് `WSS_HOST = "mqtt.kaippulli.sbs"`, `MQTT_USER`, `MQTT_PASS`, `BOARD_TOPIC = "board5"` നൽകി External NodeMCU ESP8266-ൽ flash ചെയ്യുക.
3. അതോടെ ആ ബോർഡ് `wss://mqtt.kaippulli.sbs:443` വഴി നിങ്ങളുടെ Coolify Mosquitto-യുമായി കണക്റ്റ് ആകും!
