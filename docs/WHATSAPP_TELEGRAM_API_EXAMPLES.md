# REST API, Baileys WhatsApp Bot & Telegram Bot Integration Guide

നിങ്ങളുടെ **Smart Home Hub** നൽകുന്ന REST API വഴി Baileys WhatsApp Bot, Telegram Bot, Home Assistant, അല്ലെങ്കിൽ ഏത് external സ്ക്രിപ്റ്റിൽ നിന്നും സ്വിച്ചുകൾ നിയന്ത്രിക്കാനും തത്സമയ സ്റ്റാറ്റസ് അറിയാനും കഴിയും.

- **Local Base URL:** `http://<PI_LAN_IP>:3000`
- **Public URL (Cloudflare Tunnel):** `https://iot.kaippulli.sbs`
- **Authentication Header:** `x-api-key: <YOUR_API_KEY>`

---

## 1. Core API Endpoints

### A. Live Status Query (`GET /api/status`)
എല്ലാ ബോർഡുകളുടെയും സ്വിച്ചുകളുടെയും ഇപ്പോഴത്തെ സ്റ്റാറ്റസ് അറിയാൻ:
```bash
curl -s "https://iot.kaippulli.sbs/api/status" \
  -H "x-api-key: YOUR_API_KEY"
```
Optional filters: `?room=Living` അല്ലെങ്കിൽ `?topic=board1`.

### B. Control Any Switch (`POST /api/control`)
മൂന്ന് തരത്തിൽ target സ്വിച്ച് തിരഞ്ഞെടുക്കാം:
1. `relay_id` ഉപയോഗിച്ച്:
   ```json
   { "relay_id": 1, "state": "ON", "source": "whatsapp" }
   ```
2. `topic` + `channel` ഉപയോഗിച്ച്:
   ```json
   { "topic": "board1", "channel": 2, "state": "TOGGLE", "source": "telegram" }
   ```
3. `matter_endpoint` ഉപയോഗിച്ച്:
   ```json
   { "matter_endpoint": "b4_r1", "state": "OFF", "source": "api" }
   ```

```bash
curl -X POST "https://iot.kaippulli.sbs/api/control" \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_API_KEY" \
  -d '{"topic": "board1", "channel": 1, "state": "ON", "source": "whatsapp"}'
```

---

## 2. Baileys WhatsApp Bot Example (Node.js)

നിങ്ങളുടെ നിലവിലുള്ള Baileys WhatsApp Bot-ൽ താഴെ കൊടുത്തിരിക്കുന്ന helper function ചേർക്കാം:

```javascript
// whatsapp-smarthome-handler.js
const HUB_URL = process.env.HUB_URL || 'https://iot.kaippulli.sbs';
const HUB_API_KEY = process.env.HUB_API_KEY || 'YOUR_API_KEY';

async function callHub(path, options = {}) {
  const res = await fetch(`${HUB_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': HUB_API_KEY,
      ...(options.headers || {}),
    },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/**
 * Call this inside sock.ev.on('messages.upsert', ...)
 * Commands supported:
 *   !status
 *   !on <switch name or topic:ch>
 *   !off <switch name or topic:ch>
 */
async function handleSmartHomeWhatsApp(sock, jid, text) {
  const msg = text.trim();
  const lower = msg.toLowerCase();

  if (lower === '!status') {
    const data = await callHub('/api/status');
    const lines = data.boards.map((b) => {
      const sw = b.relays
        .map((r) => `  • [${r.id}] ${r.name}: ${r.state ? '🟢 ON' : '⚫ OFF'}`)
        .join('\n');
      return `*${b.room}* (${b.online ? 'Online' : 'Offline'})\n${sw}`;
    });
    await sock.sendMessage(jid, { text: `🏠 *Smart Home Status*\n\n${lines.join('\n\n')}` });
    return true;
  }

  const match = lower.match(/^!(on|off|toggle)\s+(.+)$/);
  if (!match) return false;

  const action = match[1].toUpperCase();
  const query = match[2].trim();

  // Fetch all relays and match by ID or partial name
  const statusData = await callHub('/api/status');
  const allRelays = statusData.boards.flatMap((b) =>
    b.relays.map((r) => ({ ...r, room: b.room, mqtt_topic: b.mqtt_topic }))
  );

  const target =
    allRelays.find((r) => String(r.id) === query) ||
    allRelays.find((r) => r.name.toLowerCase().includes(query));

  if (!target) {
    await sock.sendMessage(jid, { text: `❌ "${query}" എന്ന സ്വിച്ച് കണ്ടെത്താനായില്ല. !status അടിച്ചു നോക്കൂ.` });
    return true;
  }

  const result = await callHub('/api/control', {
    method: 'POST',
    body: JSON.stringify({ relay_id: target.id, state: action, source: 'whatsapp' }),
  });

  await sock.sendMessage(jid, {
    text: `✅ ${result.relay.name} (${target.room}) -> *${action}*`,
  });
  return true;
}

module.exports = { handleSmartHomeWhatsApp };
```

---

## 3. Telegram Bot Example (Node.js - `node-telegram-bot-api`)

```javascript
// telegram-smarthome-bot.js
const TelegramBot = require('node-telegram-bot-api');

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ALLOWED_CHAT_ID = Number(process.env.ALLOWED_TELEGRAM_CHAT_ID);
const HUB_URL = process.env.HUB_URL || 'https://iot.kaippulli.sbs';
const HUB_API_KEY = process.env.HUB_API_KEY;

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

async function hubRequest(path, options = {}) {
  const res = await fetch(`${HUB_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': HUB_API_KEY,
    },
  });
  return res.json();
}

bot.onText(/\/switches/, async (msg) => {
  if (msg.chat.id !== ALLOWED_CHAT_ID) return;

  const data = await hubRequest('/api/status');
  const keyboard = [];

  for (const board of data.boards) {
    for (const relay of board.relays) {
      keyboard.push([
        {
          text: `${relay.state ? '🟢' : '⚫'} ${board.room}: ${relay.name}`,
          callback_data: `toggle:${relay.id}:${relay.state ? 'OFF' : 'ON'}`,
        },
      ]);
    }
  }

  await bot.sendMessage(msg.chat.id, '🏠 *Smart Home Controls*', {
    parse_mode: 'Markdown',
    reply_markup: { inline_keyboard: keyboard },
  });
});

bot.on('callback_query', async (query) => {
  if (query.message.chat.id !== ALLOWED_CHAT_ID) return;
  const [cmd, relayId, nextState] = (query.data || '').split(':');
  if (cmd !== 'toggle') return;

  const res = await hubRequest('/api/control', {
    method: 'POST',
    body: JSON.stringify({ relay_id: Number(relayId), state: nextState, source: 'telegram' }),
  });

  await bot.answerCallbackQuery(query.id, {
    text: res.success ? `${res.relay.name} -> ${nextState}` : res.error,
  });
});
```

---

## 4. Scenes, Master All-OFF & Watchdog Webhook Receiver (`bot.kaippulli.sbs`)

### Master All-OFF / Away Mode (`POST /api/control/all-off`)
```bash
# Turn OFF all switches except Gate & Water Pump
curl -X POST "https://iot.kaippulli.sbs/api/control/all-off" \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_API_KEY" \
  -d '{"exclude_icons": ["pump", "gate"], "source": "whatsapp"}'
```

### Execute Saved Scene (`POST /api/scenes/:id/execute`)
```bash
curl -X POST "https://iot.kaippulli.sbs/api/scenes/1/execute" \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_API_KEY" \
  -d '{"source": "telegram"}'
```

### Receive Offline / Tank-Full / High-Power Alerts in your Bot (`ALERT_WEBHOOK_URL`)
നിങ്ങളുടെ Coolify `bot.kaippulli.sbs` ആപ്പിൽ താഴെ പറയുന്ന route ചേർത്താൽ Smart Home Hub-ൽ നിന്നുള്ള Watchdog alerts നേരിട്ട് WhatsApp/Telegram-ലേക്ക് ഫോർവേഡ് ചെയ്യാം:

```javascript
app.post('/webhook/smarthome-alert', express.json(), async (req, res) => {
  if (req.headers['x-webhook-secret'] !== process.env.ALERT_WEBHOOK_SECRET) {
    return res.status(401).json({ error: 'Invalid secret' });
  }
  const { type, title, message } = req.body;
  // Send via WhatsApp Baileys or Telegram Bot:
  await sendBotAlert(`⚠️ *${title}*\n${message}\n(Type: ${type})`);
  return res.json({ received: true });
});
```
