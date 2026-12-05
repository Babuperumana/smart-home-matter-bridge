'use strict';

const mqtt = require('mqtt');
const db = require('./database');
const watchdog = require('./watchdog');
const backups = require('./backups');

let client = null;
let ioRef = null;
let connected = false;

// Tracks recent command origins (`boardTopic:channel` -> { source, expiresAt })
// so hardware confirmation messages attribute the true trigger (web/api/matter/schedule vs touch).
const pendingCommandSources = new Map();
const SOURCE_TTL_MS = 5000;

function getMatterBridgeTopics() {
  const raw = process.env.MATTER_BRIDGE_TOPICS || process.env.MATTER_BRIDGE_TOPIC || 'matter_bridge';
  return raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Routes a Matter endpoint (`b1_r1`..`b20_r4`) to the right Matter bridge topic.
 * Single bridge (default): all endpoints go to `matter_bridge`.
 * Multi-bridge (e.g., `matter_bridge,matter_bridge_2,matter_bridge_3`):
 *   b1..b8 -> bridge 0, b9..b16 -> bridge 1, b17..b20 -> bridge 2.
 */
function resolveBridgeTopicForEndpoint(matterEndpoint) {
  const bridges = getMatterBridgeTopics();
  if (bridges.length <= 1) return bridges[0] || 'matter_bridge';

  const match = String(matterEndpoint).match(/^b(\d+)_r\d+$/i);
  if (match) {
    const boardNum = Number(match[1]);
    const bridgeIdx = Math.min(Math.floor((boardNum - 1) / 8), bridges.length - 1);
    return bridges[bridgeIdx];
  }
  return bridges[0];
}

function recordPendingSource(boardTopic, channel, source) {
  const key = `${boardTopic}:${Number(channel)}`;
  pendingCommandSources.set(key, {
    source,
    expiresAt: Date.now() + SOURCE_TTL_MS,
  });
}

function consumePendingSource(boardTopic, channel) {
  const key = `${boardTopic}:${Number(channel)}`;
  const entry = pendingCommandSources.get(key);
  if (!entry) return 'touch';
  pendingCommandSources.delete(key);
  if (Date.now() > entry.expiresAt) return 'touch';
  return entry.source;
}

function parsePowerPayload(raw) {
  const normalized = String(raw).trim().toUpperCase();
  if (normalized === 'ON' || normalized === '1' || normalized === 'TRUE') return true;
  if (normalized === 'OFF' || normalized === '0' || normalized === 'FALSE') return false;
  return null;
}

/**
 * Normalizes action input ('ON', 'OFF', 'TOGGLE', 1, 0, true, false) to Tasmota payload.
 */
function normalizeCommandAction(action) {
  if (action === true || action === 1) return 'ON';
  if (action === false || action === 0) return 'OFF';
  const upper = String(action || '').trim().toUpperCase();
  if (upper === 'ON' || upper === '1' || upper === 'TRUE') return 'ON';
  if (upper === 'OFF' || upper === '0' || upper === 'FALSE') return 'OFF';
  if (upper === 'TOGGLE' || upper === '2') return 'TOGGLE';
  return null;
}

/**
 * Sends MtrUpdate to the ESP32-S3 Tasmota Matter Bridge for a virtual v_relay endpoint.
 */
function syncMatterEndpoint(matterEndpoint, isOn) {
  if (!client || !connected || !matterEndpoint) return false;
  const bridgeTopic = resolveBridgeTopicForEndpoint(matterEndpoint);
  const payload = JSON.stringify({
    Name: matterEndpoint,
    Power: isOn ? 1 : 0,
  });
  client.publish(`cmnd/${bridgeTopic}/MtrUpdate`, payload, { qos: 1 }, (err) => {
    if (err) {
      console.error(`[MQTT] Failed to publish MtrUpdate for ${matterEndpoint}:`, err.message);
    }
  });
  return true;
}

/**
 * Processes power state updates from a Tasmota slave board and syncs DB, Web UI, and Matter Bridge.
 */
function handleRelayStateUpdate(boardTopic, channel, isOn, overrideSource = null) {
  const source = overrideSource || consumePendingSource(boardTopic, channel);
  const updatedRelay = db.setRelayStateByBoardTopic(boardTopic, channel, isOn, source);
  if (!updatedRelay) return;

  if (ioRef) {
    ioRef.emit('relay:update', {
      relay: updatedRelay,
      source,
    });
  }

  // Avoid echoing back to Matter if Matter itself originated this exact command
  if (source !== 'matter' && updatedRelay.matter_endpoint) {
    syncMatterEndpoint(updatedRelay.matter_endpoint, isOn);
  }
}

/**
 * Parses MtrReceived payloads emitted by Tasmota ESP32-S3 when Google Home/Alexa acts.
 * Handles all Tasmota JSON shapes:
 *   1) {"MtrReceived":{"2":{"Ep":2,"Name":"b1_r1","Power":1}}}
 *   2) {"MtrReceived":{"b1_r1":{"Power":1}}}
 *   3) {"MtrReceived":{"Ep":2,"Name":"b1_r1","Power":1}}
 */
function handleMatterReceived(mtrReceivedObj) {
  if (!mtrReceivedObj || typeof mtrReceivedObj !== 'object') return;

  const entries = [];
  if (mtrReceivedObj.Name !== undefined || mtrReceivedObj.Power !== undefined) {
    entries.push(mtrReceivedObj);
  } else {
    for (const [key, val] of Object.entries(mtrReceivedObj)) {
      if (val && typeof val === 'object') {
        entries.push({ ...val, Name: val.Name || key });
      }
    }
  }

  for (const item of entries) {
    const epName = item.Name;
    if (!epName || item.Power === undefined) continue;

    const targetRelay = db.getRelayByMatterEndpoint(epName);
    if (!targetRelay) {
      console.warn(`[Matter] Received command for unmapped endpoint '${epName}'`);
      continue;
    }

    const desiredOn = item.Power === 1 || item.Power === true || String(item.Power).toUpperCase() === 'ON';
    const commandPayload = desiredOn ? 'ON' : 'OFF';
    console.log(`[Matter -> MQTT] ${epName} => ${targetRelay.mqtt_topic}/POWER${targetRelay.channel} ${commandPayload}`);
    publishRelayCommand(targetRelay.mqtt_topic, targetRelay.channel, commandPayload, 'matter');
  }
}

/**
 * Central MQTT message router for all Tasmota topics.
 */
function handleIncomingMessage(topic, payloadBuffer) {
  const raw = payloadBuffer.toString('utf8').trim();
  const parts = topic.split('/');
  if (parts.length < 3) return;

  const [prefix, deviceTopic, leaf] = parts;
  const matterBridgeTopics = getMatterBridgeTopics();

  // 1. Handle Matter Bridge events (`stat/matter_bridge/COMMAND`, `stat/matter_bridge/RESULT`, `tele/...`)
  if ((prefix === 'stat' || prefix === 'tele') && matterBridgeTopics.includes(deviceTopic)) {
    if (leaf === 'RESULT' || leaf === 'COMMAND') {
      try {
        const json = JSON.parse(raw);
        if (json.MtrReceived) {
          console.log(`[Matter RX] ${topic}: ${raw}`);
          handleMatterReceived(json.MtrReceived);
        }
        if (json.IrReceived && ioRef) {
          ioRef.emit('ir:learned', {
            bridgeTopic: deviceTopic,
            ir: json.IrReceived,
            receivedAt: new Date().toISOString(),
          });
        }
      } catch {
        // Ignore non-JSON console responses
      }
    }
    return;
  }

  // Ignore messages from unknown topics unless they belong to configured boards
  const board = db.getBoardByTopic(deviceTopic);
  if (!board) return;

  // 2. Online / Offline LWT (`tele/<board>/LWT`)
  if (prefix === 'tele' && leaf === 'LWT') {
    const isOnline = raw.toLowerCase() === 'online';
    const updatedBoard = db.setBoardOnlineStatus(deviceTopic, isOnline);
    if (ioRef && updatedBoard) {
      ioRef.emit('board:status', {
        boardId: updatedBoard.id,
        mqtt_topic: updatedBoard.mqtt_topic,
        online: updatedBoard.online,
        ip_address: updatedBoard.ip_address,
        last_seen: updatedBoard.last_seen,
      });
    }
    if (updatedBoard) {
      watchdog.handleBoardPresenceChange(updatedBoard, isOnline);
    }
    if (isOnline) {
      requestBoardState(deviceTopic);
    }
    return;
  }

  // 3. Direct Power Confirmation (`stat/<board>/POWER` or `stat/<board>/POWER1..8`)
  if (prefix === 'stat' && /^POWER(\d+)?$/i.test(leaf)) {
    const match = leaf.match(/^POWER(\d+)?$/i);
    const channel = match && match[1] ? Number(match[1]) : 1;
    const isOn = parsePowerPayload(raw);
    if (isOn !== null) {
      handleRelayStateUpdate(deviceTopic, channel, isOn);
    }
    return;
  }

  // 4. Telemetry Sensors (`tele/<board>/SENSOR`) - Energy (PZEM-004T) & Water Tank (SR04/VL53L0X)
  if (prefix === 'tele' && leaf === 'SENSOR') {
    handleSensorTelemetry(deviceTopic, raw);
    return;
  }

  // 5. Telemetry State / Info2 / Status5 / Status11 / `State` RESULT
  if (leaf === 'STATE' || leaf === 'INFO2' || leaf === 'STATUS5' || leaf === 'STATUS11' || leaf === 'RESULT') {
    try {
      const json = JSON.parse(raw);

      const rawIp = (json.Info2 && json.Info2.IPAddress) || (json.StatusNET && json.StatusNET.IPAddress);
      const detectedIp = backups.isPrivateLanIpv4(rawIp) ? rawIp : null;
      if (detectedIp) {
        const updatedBoard = db.setBoardOnlineStatus(deviceTopic, true, detectedIp);
        if (ioRef && updatedBoard) {
          ioRef.emit('board:status', {
            boardId: updatedBoard.id,
            mqtt_topic: updatedBoard.mqtt_topic,
            online: updatedBoard.online,
            ip_address: updatedBoard.ip_address,
            last_seen: updatedBoard.last_seen,
          });
        }
      }

      // For `stat/<board>/RESULT`, only sync full state when it's a `State` dump (contains `Time`),
      // avoiding redundant processing of single `{"POWER1":"ON"}` echoes already handled by `stat/<board>/POWER1`.
      if (leaf === 'RESULT' && json.Time === undefined) {
        return;
      }

      const stateObj = json.StatusSTS || json;
      for (const [key, val] of Object.entries(stateObj)) {
        const m = key.match(/^POWER(\d+)?$/i);
        if (m) {
          const ch = m[1] ? Number(m[1]) : 1;
          const isOn = parsePowerPayload(val);
          if (isOn !== null) {
            handleRelayStateUpdate(deviceTopic, ch, isOn, 'sync');
          }
        }
      }
    } catch {
      // Ignore malformed JSON payloads
    }
  }
}

function handleSensorTelemetry(boardTopic, rawJson) {
  try {
    const json = JSON.parse(rawJson);

    // A. Energy Monitoring (PZEM-004T / HLW8012)
    if (json.ENERGY && typeof json.ENERGY === 'object') {
      const e = json.ENERGY;
      const reading = {
        board_topic: boardTopic,
        sensor_type: 'energy',
        voltage: Number(e.Voltage ?? 0),
        current_a: Number(e.Current ?? 0),
        power_w: Number(e.Power ?? 0),
        energy_kwh: Number(e.Today ?? e.Total ?? 0),
      };
      db.recordSensorReading(reading);
      if (ioRef) ioRef.emit('sensor:energy', reading);

      const powerRules = db.getRulesByBoardAndType(boardTopic, 'high_power_alert');
      for (const rule of powerRules) {
        if (reading.power_w >= rule.threshold_value) {
          db.markRuleTriggered(rule.id);
          watchdog.sendAlert({
            type: 'high_power',
            title: `High Power Alert (${boardTopic})`,
            message: `${boardTopic} load reached ${reading.power_w}W (limit: ${rule.threshold_value}W, ${reading.voltage}V).`,
            boardTopic,
            data: reading,
            cooldownKey: `power:${boardTopic}`,
            cooldownMs: 300000,
          });
        }
      }
    }

    // B. Water Tank Level (SR04 / VL53L0X / Custom Tank JSON)
    const distSource = json.SR04 || json.VL53L0X || json.VL53L1X || null;
    if (distSource && distSource.Distance !== undefined) {
      const distCm = Number(distSource.Distance);
      if (!Number.isNaN(distCm) && distCm > 0) {
        const tankRules = db.getRulesByBoardAndType(boardTopic, 'tank_auto_off');
        const refRule = tankRules[0];
        const emptyCm = refRule ? Number(refRule.tank_empty_cm) : 120;
        const fullCm = refRule ? Number(refRule.tank_full_cm) : 15;
        const span = Math.max(emptyCm - fullCm, 1);
        const pct = Math.min(Math.max(Math.round(((emptyCm - distCm) / span) * 100), 0), 100);

        const reading = {
          board_topic: boardTopic,
          sensor_type: 'tank',
          tank_percent: pct,
          distance_cm: distCm,
        };
        db.recordSensorReading(reading);
        if (ioRef) ioRef.emit('sensor:tank', reading);

        for (const rule of tankRules) {
          if (pct >= rule.threshold_value && rule.target_relay_id) {
            const relay = db.getRelayById(rule.target_relay_id);
            if (relay && relay.state) {
              console.log(`[Automation] Tank ${pct}% >= ${rule.threshold_value}% -> Turning OFF ${relay.name}`);
              publishRelayCommand(relay.mqtt_topic, relay.channel, 'OFF', 'automation');
              db.markRuleTriggered(rule.id);
              watchdog.sendAlert({
                type: 'tank_full',
                title: `Water Tank Full (${pct}%)`,
                message: `Tank level reached ${pct}% (${distCm} cm). Automatically turned OFF ${relay.name}.`,
                boardTopic,
                data: reading,
                cooldownKey: `tank:${boardTopic}`,
                cooldownMs: 120000,
              });
            }
          }
        }
      }
    }
  } catch {
    // Ignore malformed sensor payloads
  }
}

function requestBoardState(boardTopic) {
  if (!client || !connected) return;
  client.publish(`cmnd/${boardTopic}/State`, '', { qos: 0 });
  client.publish(`cmnd/${boardTopic}/Status`, '5', { qos: 0 });
}

function publishIrCommand(bridgeTopic, commandName = 'IRsend', payloadObj = {}) {
  if (!client || !connected) {
    throw new Error('MQTT broker is currently disconnected.');
  }
  const targetBridge = bridgeTopic || getMatterBridgeTopics()[0] || 'matter_bridge';
  const safeCmd = commandName === 'IRhvac' ? 'IRhvac' : 'IRsend';
  const topic = `cmnd/${targetBridge}/${safeCmd}`;
  const payload = typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj);

  client.publish(topic, payload, { qos: 1 }, (err) => {
    if (err) console.error(`[MQTT] Failed to publish IR command to ${topic}:`, err.message);
  });

  return { topic, payload };
}

function requestAllBoardsState() {
  const boards = db.getAllBoardsWithRelays();
  for (const board of boards) {
    requestBoardState(board.mqtt_topic);
  }
}

/**
 * Publishes a relay control command (`ON`, `OFF`, or `TOGGLE`) to a Tasmota board.
 */
function publishRelayCommand(boardTopic, channel, action, source = 'api') {
  const payload = normalizeCommandAction(action);
  if (!payload) {
    throw new Error(`Invalid relay action '${action}'. Expected ON, OFF, or TOGGLE.`);
  }
  if (!client || !connected) {
    throw new Error('MQTT broker is currently disconnected.');
  }

  const ch = Number(channel);
  recordPendingSource(boardTopic, ch, source);

  const topic = `cmnd/${boardTopic}/POWER${ch}`;
  client.publish(topic, payload, { qos: 1 }, (err) => {
    if (err) {
      console.error(`[MQTT] Failed to publish to ${topic}:`, err.message);
    }
  });

  return { topic, payload };
}

/**
 * Connects to the Mosquitto MQTT broker with automatic reconnection.
 */
function initMqtt(io) {
  ioRef = io;

  const mqttUrl = process.env.MQTT_URL || 'mqtt://127.0.0.1:1883';
  const username = process.env.MQTT_USERNAME || '';
  const password = process.env.MQTT_PASSWORD || '';

  const options = {
    clientId: `smarthome-hub-${Math.random().toString(16).slice(2, 8)}`,
    clean: true,
    keepalive: 30,
    reconnectPeriod: 3000,
    connectTimeout: 10000,
  };

  if (username) {
    options.username = username;
    options.password = password;
  }

  client = mqtt.connect(mqttUrl, options);

  client.on('connect', () => {
    connected = true;
    console.log(`[MQTT] Connected to ${mqttUrl}`);

    const subscriptions = [
      'stat/+/POWER',
      'stat/+/POWER1',
      'stat/+/POWER2',
      'stat/+/POWER3',
      'stat/+/POWER4',
      'stat/+/POWER5',
      'stat/+/POWER6',
      'stat/+/POWER7',
      'stat/+/POWER8',
      'stat/+/RESULT',
      'stat/+/COMMAND',
      'stat/+/STATUS5',
      'stat/+/STATUS11',
      'tele/+/LWT',
      'tele/+/STATE',
      'tele/+/SENSOR',
      'tele/+/INFO2',
      'tele/+/RESULT',
      'tele/+/COMMAND',
    ];

    client.subscribe(subscriptions, { qos: 1 }, (err) => {
      if (err) {
        console.error('[MQTT] Subscription error:', err.message);
      } else {
        console.log('[MQTT] Subscribed to Tasmota & Matter Bridge topics');
        requestAllBoardsState();
      }
    });

    if (ioRef) {
      ioRef.emit('mqtt:status', { connected: true });
    }
  });

  client.on('reconnect', () => {
    console.log('[MQTT] Reconnecting to broker...');
  });

  client.on('offline', () => {
    connected = false;
    console.warn('[MQTT] Broker connection offline');
    if (ioRef) {
      ioRef.emit('mqtt:status', { connected: false });
    }
  });

  client.on('error', (err) => {
    console.error('[MQTT] Connection error:', err.message);
  });

  client.on('message', handleIncomingMessage);

  return client;
}

function isMqttConnected() {
  return connected;
}

function disconnectMqtt() {
  return new Promise((resolve) => {
    if (!client) {
      resolve();
      return;
    }
    connected = false;
    client.end(false, {}, () => resolve());
  });
}

module.exports = {
  initMqtt,
  isMqttConnected,
  disconnectMqtt,
  publishRelayCommand,
  publishIrCommand,
  syncMatterEndpoint,
  requestBoardState,
  requestAllBoardsState,
  normalizeCommandAction,
  handleIncomingMessage,
  handleMatterReceived,
};
