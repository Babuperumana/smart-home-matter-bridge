# Google Home (Nest Mini) & Amazon Alexa Matter Pairing Guide

ഈ ഗൈഡ് ഉപയോഗിച്ച് നിങ്ങളുടെ **ESP32-S3 (`tasmota32s3`)** Master Matter Bridge-നെ **Google Home (Google Nest Mini)**-ലും **Amazon Alexa**-യിലും pair ചെയ്യാം. 32 Virtual Endpoints (`b1_r1`..`b8_r4`) മുൻകൂട്ടി സജ്ജീകരിച്ചിരിക്കുന്നതിനാൽ ഭാവിയിൽ `board6`, `board7`, `board8` ചേർക്കുമ്പോൾ Google Home / Alexa വീണ്ടും pair ചെയ്യേണ്ടതില്ല!

---

## മുൻകരുതലുകൾ (Prerequisites before Pairing)
1. നിങ്ങളുടെ ഫോൺ, Google Nest Mini / Alexa Echo, ESP32-S3 എന്നിവ **ഒരേ 2.4GHz Wi-Fi / LAN നെറ്റ്‌വർക്കിൽ** ആയിരിക്കണം.
2. റൂട്ടറിൽ **IPv6 (SLAAC / Link-local)** ഉം **mDNS / Multicast** ഉം enable ആയിരിക്കണം (AP Isolation / Client Isolation OFF ആയിരിക്കണം).
3. ESP32-S3 Tasmota Web UI -> **Configuration -> Configure Matter**-ൽ 32 `v_relay` endpoints (`b1_r1` .. `b8_r4`) add ചെയ്ത് device reboot ചെയ്തിരിക്കണം.

---

## ഭാഗം 1: Google Home Developer Console Setup (VID `0xFFF1` / PID `0x8000`)

Tasmota ഉപയോഗിക്കുന്നത് open-source Matter test Vendor ID (`0xFFF1`) ആയതിനാൽ, Google Home App-ൽ Matter Bridge ചേർക്കുന്നതിന് മുമ്പ് **Google Home Developer Console**-ൽ ഒറ്റത്തവണ test integration ചേർക്കണം (ഇത് പൂർണ്ണമായും സൗജന്യമാണ്):

1. ബ്രൗസറിൽ തുറക്കുക: `https://console.home.google.com/`
2. Google Home App-ൽ ഉപയോഗിക്കുന്ന **അതേ Google Account** വഴി sign in ചെയ്യുക.
3. **Create a project** ക്ലിക്ക് ചെയ്ത് പ്രോജക്റ്റിന് ഒരു പേര് നൽകുക (ഉദാ: `My Smart Home Bridge`).
4. ഇടത് മെനുവിൽ **Matter -> Add integration** (അല്ലെങ്കിൽ **Develop -> Matter**) തിരഞ്ഞെടുക്കുക.
5. താഴെ പറയുന്ന വിവരങ്ങൾ നൽകുക:
   - **Device type:** `Bridge` (അല്ലെങ്കിൽ `On/Off Light` / `Smart Plug`)
   - **Vendor ID (VID):** `0xFFF1` (Testing Vendor ID)
   - **Product ID (PID):** `0x8000` (Tasmota Default Matter PID)
   - *Note:* ചില വേർഷനുകളിൽ `0xFFF1` test integration-ൽ **Setup & Validate** പേജിൽ **Save** ചെയ്താൽ ഉടൻ തന്നെ നിങ്ങളുടെ Google account-ന് Matter test devices pair ചെയ്യാനുള്ള അനുമതി ലഭിക്കും.

---

## ഭാഗം 2: Google Home App-ൽ (Nest Mini) Pair ചെയ്യുന്ന വിധം

1. നിങ്ങളുടെ **ESP32-S3 Tasmota Web UI** തുറക്കുക (LAN IP വഴിയോ, അഡ്മിൻ ആവശ്യങ്ങൾക്കായി Cloudflare Tunnel വഴിയുള്ള `https://matter.kaippulli.sbs` വഴിയോ) -> **Configuration -> Configure Matter**.
   *(ശ്രദ്ധിക്കുക: Google Nest Mini / Alexa pairing നടക്കുമ്പോൾ ഫോണും ESP32-S3-ഉം പ്രാദേശിക Wi-Fi-യിൽ തന്നെ ആയിരിക്കണം).*
2. സ്ക്രീനിൽ കാണുന്ന **Matter QR Code** ഉം **11-digit Manual Pairing Code** ഉം തയ്യാറാക്കി വെക്കുക.
3. ഫോണിൽ **Google Home App** തുറക്കുക:
   - **Devices** ടാബിൽ **`+ Add`** -> **`Matter-enabled device`** ക്ലിക്ക് ചെയ്യുക.
   - ESP32-S3-ന്റെ **QR Code** scan ചെയ്യുക (അല്ലെങ്കിൽ **`Set up without QR code`** ക്ലിക്ക് ചെയ്ത് 11-digit manual code നൽകുക).
   - *"Uncertified device"* warning വന്നാൽ **`Continue anyway`** / **`I understand`** അമർത്തുക.
4. ഏതാനും സെക്കൻഡുകൾക്കുള്ളിൽ Google Home Bridge connect ആകുകയും 32 virtual switches (`b1_r1` .. `b8_r4`) കാണിക്കുകയും ചെയ്യും.
5. ഓരോ സ്വിച്ചിനും നിങ്ങളുടെ യഥാർത്ഥ പേര് നൽകുക (ഉദാ: `b1_r1` -> `"Main Ceiling Light"`, Room: `"Living Room"`).
   - **Tip:** `b6_r1`..`b8_r4` എന്നിവയെ `"Reserved Slots"` എന്നൊരു മുറിയിലേക്ക് മാറ്റിവെക്കുക. ഭാവിയിൽ `board6` വാങ്ങി ചേർക്കുമ്പോൾ അവയെ ആ മുറിയിലേക്ക് rename ചെയ്താൽ മതി!
6. ഇനി Google Nest Mini-യോട് പറഞ്ഞു നോക്കുക:
   > *"Hey Google, turn on Main Ceiling Light"*

---

## ഭാഗം 3: Amazon Alexa-യിൽ Pair ചെയ്യുന്ന വിധം (Multi-Admin / Direct)

നിങ്ങൾക്ക് **Matter-compatible Alexa Echo** (ഉദാ. Echo Dot 4th/5th Gen, Echo Show, Echo 4th Gen) ഉണ്ടെങ്കിൽ രണ്ട് വഴികളിൽ ചേർക്കാം:

### രീതി A: Google Home വഴി Multi-Admin Sharing (ഏറ്റവും എളുപ്പം)
1. Google Home App-ൽ നിങ്ങളുടെ **SmartHome Matter Bridge** തുറക്കുക -> Settings (Gear icon) -> **Linked Matter apps & services** -> **Link apps & services**.
2. ഇപ്പോൾ ഒരു പുതിയ 11-digit pairing code ജനറേറ്റ് ആകും.
3. **Amazon Alexa App** തുറക്കുക -> **Devices** -> **`+`** -> **Add Device** -> **Matter** -> **Yes** -> Google Home നൽകിയ pairing code enter ചെയ്യുക.

### രീതി B: ESP32-S3 Web UI-യിൽ നിന്ന് നേരിട്ട്
1. ESP32-S3 Tasmota UI -> **Configure Matter** പേജിൽ **Open Commissioning Window** (Matter pairing mode) തുറക്കുക.
2. Alexa App-ൽ **Devices -> + -> Add Device -> Matter -> Scan QR Code** വഴി നേരിട്ട് pair ചെയ്യുക.

---

## Two-Way Sync പരിശോധന
1. **Nest Mini-യോട് Light ON ചെയ്യാൻ പറയുക** -> Relay ON ആകുന്നുണ്ടോ, Web Dashboard-ൽ switch പച്ചയാകുന്നുണ്ടോ എന്ന് പരിശോധിക്കുക.
2. **ചുവരിലെ TTP223 Touch തൊട്ട് OFF ആക്കുക** -> 1 സെക്കൻഡിനുള്ളിൽ Google Home App-ലും Web Dashboard-ലും അത് OFF ആയി മാറുന്നുണ്ടെന്ന് ഉറപ്പാക്കുക!
