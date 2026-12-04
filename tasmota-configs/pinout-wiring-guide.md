# NodeMCU ESP8266 (CH340) + 4-Channel Relay + 4x TTP223 Touch Sensor Wiring Guide

ഈ ഗൈഡ് പ്രകാരം ഓരോ **NodeMCU ESP8266 (CH340)** ബോർഡിലും 4 റിലേകളും 4 **TTP223 Capacitive Touch** സ്വിച്ചുകളും കൃത്യമായി വയർ ചെയ്യാവുന്നതാണ്. ഇന്റർനെറ്റോ Wi-Fi-യോ ഇല്ലെങ്കിൽ പോലും TTP223 ടച്ച് സ്വിച്ചുകൾ തൽക്ഷണം (0ms delay) പ്രവർത്തിക്കുകയും, Wi-Fi/MQTT ലഭ്യമാകുമ്പോൾ വെബ് ഡാഷ്‌ബോർഡ്, WhatsApp/Telegram API, Matter Bridge (Google Home / Alexa) എന്നിവയുമായി 2-way sync ആകുകയും ചെയ്യും.

---

## 1. Exact GPIO Pinout Mapping (Per NodeMCU Board)

| Function | NodeMCU Label | ESP8266 GPIO | Tasmota Component | Tasmota ID | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Relay 1** | `D1` | `GPIO5` | `Relay1` / `Relay_i1` | `224` / `256` | Safe boot pin |
| **Relay 2** | `D2` | `GPIO4` | `Relay2` / `Relay_i2` | `225` / `257` | Safe boot pin |
| **Relay 3** | `D5` | `GPIO14` | `Relay3` / `Relay_i3` | `226` / `258` | Safe boot pin |
| **Relay 4** | `D6` | `GPIO12` | `Relay4` / `Relay_i4` | `227` / `259` | Safe boot pin |
| **Touch 1 (CH1)** | `D7` | `GPIO13` | `Switch_n1` | `192` | Safe boot pin |
| **Touch 2 (CH2)** | `D3` | `GPIO0` | `Switch_n2` | `193` | **Boot-critical pin** (See Warning below!) |
| **Touch 3 (CH3)** | `D4` | `GPIO2` | `Switch_n3` | `194` | **Boot-critical pin** (See Warning below!) |
| **Touch 4 (CH4)** | `D0` | `GPIO16` | `Switch_n4` | `195` | No internal pull-up; works natively with `Switch_n4` |

> **Relay Active-HIGH vs Active-LOW:**
> സാധാരണ വിപണിയിൽ ലഭിക്കുന്ന 5V Optocoupler 4-Channel Relay ബോർഡുകൾ **Active-LOW** ആണ് (`IN` പിൻ `LOW` ആകുമ്പോൾ റിലേ ON ആകും). അങ്ങനെയുള്ള ബോർഡുകളിൽ `224..227` (`Relay1..4`)-ന് പകരം `256..259` (`Relay_i1..4`) ഉപയോഗിക്കുക.

---

## 2. CRITICAL HARDWARE WARNING: `D3 (GPIO0)` & `D4 (GPIO2)` Boot Safety

ESP8266 ബൂട്ട് ചെയ്യുമ്പോൾ **`GPIO0 (D3)`**, **`GPIO2 (D4)`** എന്നീ പിന്നുകൾ **HIGH (3.3V)** ആയിരിക്കണം (`GPIO0` LOW ആയാൽ ESP8266 Flash/Programming mode-ലേക്ക് പോകും, normal boot ആകില്ല!).

സാധാരണ TTP223 മൊഡ്യൂളിൽ (Pad `A` & `B` open ആയിരിക്കുമ്പോൾ) ടച്ച് ചെയ്യാത്തപ്പോൾ output **LOW (0V)** ആയിരിക്കും. അത് നേരിട്ട് `D3 (GPIO0)` അല്ലെങ്കിൽ `D4 (GPIO2)`-ൽ കുത്തിയാൽ പവർ ഓൺ ചെയ്യുമ്പോൾ ESP8266 ബൂട്ട് ആകില്ല.

### പരിഹാരം (Recommended Method — Best & Cleanest):
1. **നാല് TTP223 മൊഡ്യൂളുകളിലും Pad `A` സോൾഡർ ചെയ്ത് short ചെയ്യുക (Active-LOW, Momentary mode; Pad `B` open ആക്കി വെക്കുക):**
   - ഇപ്പോൾ ടച്ച് ചെയ്യാത്ത സമയത്ത് (Idle) output **HIGH (3.3V)** ആയിരിക്കും — അതിനാൽ `D3 (GPIO0)`-ഉം `D4 (GPIO2)`-ഉം സുരക്ഷിതമായി ബൂട്ട് ആകും!
   - ടച്ച് ചെയ്യുമ്പോൾ output **LOW (0V)** ആകും.
   - Tasmota-യിൽ `SwitchMode1 3; SwitchMode2 3; SwitchMode3 3; SwitchMode4 3` (`PUSHBUTTON`) നൽകുക. ടച്ച് ചെയ്യുമ്പോൾ തന്നെ റിലേ toggle ആകും.
2. **ബദൽ മാർഗം (Pad `A` open ആക്കി നിർത്തുകയാണെങ്കിൽ):**
   - `D3 (GPIO0)`-നും `D4 (GPIO2)`-നും `3.3V` വഴി `4.7kΩ` pull-up resistor നൽകുകയും, TTP223 OUT-ൽ നിന്ന് `1N4148` diode (cathode TTP223 ഭാഗത്തേക്ക്) ഉപയോഗിച്ച് isolation നൽകുകയോ, അല്ലെങ്കിൽ `SwitchMode 4` ഉപയോഗിച്ച് power-up-നു ശേഷം മാത്രം TTP223 കണക്റ്റ് ചെയ്യുകയോ വേണം. **Pad `A` solder ചെയ്യുകയാണ് ഏറ്റവും ലളിതവും 100% വിശ്വസനീയവുമായ മാർഗം.**

---

## 3. Power Supply Wiring Best Practices

1. **NodeMCU Power:** 5V regulated supply `VIN` (or Micro-USB) വഴി നൽകുക (`GND` common ആക്കുക).
2. **Relay Module Power:** 5V Relay coils-ന് കറന്റ് കൂടുതൽ ആവശ്യമുള്ളതിനാൽ NodeMCU-വിന്റെ 5V regulator-ന് പകരം 5V Power Supply-യിൽ നിന്ന് **നേരിട്ട്** Relay `VCC` & `GND`-യിലേക്ക് നൽകുക (`JD-VCC` jumper ഇട്ട് 5V നൽകുക, common `GND` നിർബന്ധം).
3. **TTP223 Power:** TTP223 മൊഡ്യൂളുകൾക്ക് NodeMCU-വിലെ **`3V3` (3.3V)** പിൻ വഴി പവർ നൽകുക (5V നൽകരുത് — കാരണം `3.3V` logic ആണ് ESP8266 GPIO-കൾക്ക് സുരക്ഷിതം).
4. **Decoupling Capacitor:** AC ലോഡുകൾ (Fan/Tube/Motor) സ്വിച്ച് ചെയ്യുമ്പോൾ EMI noise വരാതിരിക്കാൻ NodeMCU-വിന്റെ `3V3` - `GND` ഇടയിൽ `100µF` electrolytic + `0.1µF` ceramic capacitor ഘടിപ്പിക്കുന്നത് false touch ഒഴിവാക്കും.

---

## 4. Last Position Memory (കറന്റ് പോയി വന്നാലും പഴയ ON/OFF നില ഓർമ്മിക്കാൻ)

TTP223 തൊടുമ്പോഴും, Web/Google Home വഴി മാറ്റുമ്പോഴും, **കറന്റ് പോയി തിരികെ വരുമ്പോഴും** അവസാനത്തെ ON/OFF അവസ്ഥ കൃത്യമായി ഓർമ്മിച്ചിരിക്കാൻ താഴെ പറയുന്ന രീതിയാണ് ഏറ്റവും മികച്ചത്:

1. **TTP223-ൽ Pad `B` OPEN ആക്കി വെക്കുക (Momentary Mode), Pad `A` മാത്രം SHORT ചെയ്യുക (Active-LOW):**
   - *എന്തുകൊണ്ട് Pad `B` Latching Mode ഉപയോഗിക്കരുത്?* Latching mode-ൽ കറന്റ് പോയാൽ TTP223 ചിപ്പ് സ്വയം OFF ആയി റീസെറ്റ് ആകും, കൂടാതെ Google Home വഴി സ്വിച്ച് ഓഫ് ചെയ്താൽ TTP223-ന്റെ അവസ്ഥയുമായി പൊരുത്തക്കേടുമുണ്ടാകും.
   - Momentary Mode-ൽ **NodeMCU Flash Memory** ആണ് സ്വിച്ചിന്റെ ON/OFF നില സൂക്ഷിക്കുന്നത്!
2. **Tasmota Memory Commands (`SaveState 1; SaveData 1; PowerOnState 3`):**
   - നമ്മുടെ `Backlog`-ൽ ഈ 3 കമാൻഡുകൾ ഉൾപ്പെടുത്തിയിട്ടുണ്ട്:
     - `SaveState 1` & `SaveData 1`: ഓരോ തവണയും TTP223 തൊടുമ്പോഴോ Google Home/Web വഴി മാറ്റുമ്പോഴോ 1 സെക്കൻഡിനുള്ളിൽ ആ നില ESP8266 Flash-ൽ save ചെയ്യും.
     - `PowerOnState 3`: കറന്റ് പോയി തിരികെ വരുമ്പോൾ അവസാനം ഉണ്ടായിരുന്ന അതേ **ON അല്ലെങ്കിൽ OFF** അവസ്ഥ തൽക്ഷണം തിരികെ കൊണ്ടുവരും!
   - *(അഥവാ Remote WSS firmware ആയ `remote-esp8266-wss.ino` ആണ് ഉപയോഗിക്കുന്നതെങ്കിൽ അതിലും `EEPROM` വഴി ഇതേ Last-State Memory ഉൾപ്പെടുത്തിയിട്ടുണ്ട്).*
