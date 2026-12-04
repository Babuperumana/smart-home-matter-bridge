'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

let db = null;

/**
 * Default seed configuration for the 5 initial ESP8266 slave boards (20 relays).
 * Reserved Matter endpoints b6_r1..b8_r4 are kept free on the ESP32-S3 bridge
 * so future boards added from the UI bind automatically without bridge changes.
 */
const DEFAULT_SEED_BOARDS = [
  {
    name: 'Living Room Board',
    room: 'Living Room',
    mqtt_topic: 'board1',
    location_type: 'local',
    relays: [
      { channel: 1, name: 'Main Ceiling Light', icon: 'bulb', matter_endpoint: 'b1_r1' },
      { channel: 2, name: 'Living Room Fan', icon: 'fan', matter_endpoint: 'b1_r2' },
      { channel: 3, name: 'TV & Media Socket', icon: 'tv', matter_endpoint: 'b1_r3' },
      { channel: 4, name: 'Ambient Strip Light', icon: 'bulb', matter_endpoint: 'b1_r4' },
    ],
  },
  {
    name: 'Master Bedroom Board',
    room: 'Master Bedroom',
    mqtt_topic: 'board2',
    location_type: 'local',
    relays: [
      { channel: 1, name: 'Bedroom Main Light', icon: 'bulb', matter_endpoint: 'b2_r1' },
      { channel: 2, name: 'Bedroom Ceiling Fan', icon: 'fan', matter_endpoint: 'b2_r2' },
      { channel: 3, name: 'Bedside Lamp', icon: 'bulb', matter_endpoint: 'b2_r3' },
      { channel: 4, name: 'AC / Heavy Plug', icon: 'ac', matter_endpoint: 'b2_r4' },
    ],
  },
  {
    name: 'Kitchen & Dining Board',
    room: 'Kitchen',
    mqtt_topic: 'board3',
    location_type: 'local',
    relays: [
      { channel: 1, name: 'Kitchen Tube Light', icon: 'bulb', matter_endpoint: 'b3_r1' },
      { channel: 2, name: 'Exhaust Fan', icon: 'fan', matter_endpoint: 'b3_r2' },
      { channel: 3, name: 'Dining Light', icon: 'bulb', matter_endpoint: 'b3_r3' },
      { channel: 4, name: 'Mixer / Appliance Plug', icon: 'plug', matter_endpoint: 'b3_r4' },
    ],
  },
  {
    name: 'Porch & Exterior Board',
    room: 'Porch & Outside',
    mqtt_topic: 'board4',
    location_type: 'local',
    relays: [
      { channel: 1, name: 'Sit-out Porch Light', icon: 'bulb', matter_endpoint: 'b4_r1' },
      { channel: 2, name: 'Gate Pillar Lights', icon: 'bulb', matter_endpoint: 'b4_r2' },
      { channel: 3, name: 'Carport Floodlight', icon: 'bulb', matter_endpoint: 'b4_r3' },
      { channel: 4, name: 'Garden Water Pump', icon: 'pump', matter_endpoint: 'b4_r4' },
    ],
  },
  {
    name: 'Guest / Remote Node',
    room: 'Guest Room',
    mqtt_topic: 'board5',
    location_type: 'remote',
    relays: [
      { channel: 1, name: 'Guest Room Light', icon: 'bulb', matter_endpoint: 'b5_r1' },
      { channel: 2, name: 'Guest Room Fan', icon: 'fan', matter_endpoint: 'b5_r2' },
      { channel: 3, name: 'Corridor Night Lamp', icon: 'bulb', matter_endpoint: 'b5_r3' },
      { channel: 4, name: 'Remote Gate / Auxiliary', icon: 'gate', matter_endpoint: 'b5_r4' },
    ],
  },
];

// Pre-provisioned Matter endpoint pool supporting up to 20 boards x 4 relays (b1_r1..b20_r4)
// so new boards added via UI never require backend or Coolify changes.
const ALL_RESERVED_ENDPOINTS = [];
for (let b = 1; b <= 20; b += 1) {
  for (let r = 1; r <= 4; r += 1) {
    ALL_RESERVED_ENDPOINTS.push(`b${b}_r${r}`);
  }
}

/**
 * Initializes the SQLite database connection, creates tables/indexes, and seeds defaults.
 * @param {string} [customPath] - Optional override path (useful for tests, e.g., ':memory:')
 * @returns {import('better-sqlite3').Database}
 */
function initDatabase(customPath) {
  const dbPath = customPath || process.env.DB_PATH || path.join(__dirname, 'data', 'smarthome.db');

  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS boards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      room TEXT NOT NULL DEFAULT 'General',
      mqtt_topic TEXT NOT NULL UNIQUE,
      location_type TEXT NOT NULL DEFAULT 'local' CHECK(location_type IN ('local', 'remote')),
      relay_count INTEGER NOT NULL DEFAULT 4 CHECK(relay_count BETWEEN 1 AND 8),
      online INTEGER NOT NULL DEFAULT 0,
      ip_address TEXT DEFAULT NULL,
      last_seen TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS relays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id INTEGER NOT NULL,
      channel INTEGER NOT NULL CHECK(channel BETWEEN 1 AND 8),
      name TEXT NOT NULL,
      icon TEXT NOT NULL DEFAULT 'bulb',
      state INTEGER NOT NULL DEFAULT 0 CHECK(state IN (0, 1)),
      matter_endpoint TEXT UNIQUE DEFAULT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE,
      UNIQUE(board_id, channel)
    );

    CREATE TABLE IF NOT EXISTS schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      relay_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      cron_expression TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('ON', 'OFF', 'TOGGLE')),
      enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
      last_run TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (relay_id) REFERENCES relays(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      relay_id INTEGER DEFAULT NULL,
      board_topic TEXT DEFAULT NULL,
      channel INTEGER DEFAULT NULL,
      action TEXT NOT NULL,
      source TEXT NOT NULL,
      details TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (relay_id) REFERENCES relays(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS scenes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      icon TEXT NOT NULL DEFAULT 'sparkles',
      description TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS scene_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scene_id INTEGER NOT NULL,
      relay_id INTEGER NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('ON', 'OFF', 'TOGGLE')),
      FOREIGN KEY (scene_id) REFERENCES scenes(id) ON DELETE CASCADE,
      FOREIGN KEY (relay_id) REFERENCES relays(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sensor_readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id INTEGER DEFAULT NULL,
      board_topic TEXT NOT NULL,
      sensor_type TEXT NOT NULL CHECK(sensor_type IN ('energy', 'tank')),
      voltage REAL DEFAULT NULL,
      current_a REAL DEFAULT NULL,
      power_w REAL DEFAULT NULL,
      energy_kwh REAL DEFAULT NULL,
      tank_percent REAL DEFAULT NULL,
      distance_cm REAL DEFAULT NULL,
      recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS automation_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      board_topic TEXT NOT NULL,
      rule_type TEXT NOT NULL CHECK(rule_type IN ('tank_auto_off', 'high_power_alert')),
      threshold_value REAL NOT NULL,
      target_relay_id INTEGER DEFAULT NULL,
      tank_empty_cm REAL NOT NULL DEFAULT 120,
      tank_full_cm REAL NOT NULL DEFAULT 15,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
      last_triggered TEXT DEFAULT NULL,
      FOREIGN KEY (target_relay_id) REFERENCES relays(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS ir_remotes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      room TEXT NOT NULL DEFAULT 'Living Room',
      device_type TEXT NOT NULL DEFAULT 'tv' CHECK(device_type IN ('tv', 'ac', 'fan', 'custom')),
      bridge_topic TEXT NOT NULL DEFAULT 'matter_bridge',
      buttons_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_boards_topic ON boards(mqtt_topic);
    CREATE INDEX IF NOT EXISTS idx_relays_matter ON relays(matter_endpoint);
    CREATE INDEX IF NOT EXISTS idx_logs_created ON activity_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sensors_topic_type ON sensor_readings(board_topic, sensor_type, id DESC);
  `);

  seedInitialBoardsIfEmpty();
  seedAddonsIfEmpty();
  return db;
}

function getDb() {
  if (!db) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return db;
}

function closeDatabase() {
  if (db) {
    db.close();
    db = null;
  }
}

/**
 * Seeds the initial 5 boards (20 relays) only on first boot when no boards exist.
 */
function seedInitialBoardsIfEmpty() {
  const database = getDb();
  const { count } = database.prepare('SELECT COUNT(*) AS count FROM boards').get();
  if (count > 0) return;

  const insertBoard = database.prepare(`
    INSERT INTO boards (name, room, mqtt_topic, location_type, relay_count)
    VALUES (@name, @room, @mqtt_topic, @location_type, @relay_count)
  `);

  const insertRelay = database.prepare(`
    INSERT INTO relays (board_id, channel, name, icon, matter_endpoint)
    VALUES (@board_id, @channel, @name, @icon, @matter_endpoint)
  `);

  const seedTx = database.transaction(() => {
    for (const board of DEFAULT_SEED_BOARDS) {
      const info = insertBoard.run({
        name: board.name,
        room: board.room,
        mqtt_topic: board.mqtt_topic,
        location_type: board.location_type,
        relay_count: board.relays.length,
      });
      const boardId = info.lastInsertRowid;

      for (const relay of board.relays) {
        insertRelay.run({
          board_id: boardId,
          channel: relay.channel,
          name: relay.name,
          icon: relay.icon,
          matter_endpoint: relay.matter_endpoint,
        });
      }
    }
  });

  seedTx();
}

/**
 * Seeds default Scenes, Water-Tank/Power rules, and sample IR remotes once.
 */
function seedAddonsIfEmpty() {
  const database = getDb();

  const { sceneCount } = database.prepare('SELECT COUNT(*) AS sceneCount FROM scenes').get();
  if (sceneCount === 0) {
    const livingLight = getRelayByBoardAndChannel('board1', 1);
    const porchLight = getRelayByBoardAndChannel('board4', 1);
    const livingFan = getRelayByBoardAndChannel('board1', 2);

    if (livingLight && porchLight) {
      const info = database.prepare(`
        INSERT INTO scenes (name, icon, description)
        VALUES ('Evening Welcome', 'sunset', 'Turns on Living Room Main Light and Porch Light')
      `).run();
      const sceneId = info.lastInsertRowid;
      const insAct = database.prepare('INSERT INTO scene_actions (scene_id, relay_id, action) VALUES (?, ?, ?)');
      insAct.run(sceneId, livingLight.id, 'ON');
      insAct.run(sceneId, porchLight.id, 'ON');
      if (livingFan) insAct.run(sceneId, livingFan.id, 'ON');
    }
  }

  const { ruleCount } = database.prepare('SELECT COUNT(*) AS ruleCount FROM automation_rules').get();
  if (ruleCount === 0) {
    const pumpRelay = getRelayByBoardAndChannel('board4', 4);
    database.prepare(`
      INSERT INTO automation_rules (name, board_topic, rule_type, threshold_value, target_relay_id, tank_empty_cm, tank_full_cm, enabled)
      VALUES ('Overhead Tank Auto Cut-off', 'board4', 'tank_auto_off', 95, ?, 120, 15, 1)
    `).run(pumpRelay ? pumpRelay.id : null);

    database.prepare(`
      INSERT INTO automation_rules (name, board_topic, rule_type, threshold_value, target_relay_id, enabled)
      VALUES ('Main Line High Load Alert (W)', 'board1', 'high_power_alert', 3500, NULL, 1)
    `).run();
  }

  const { irCount } = database.prepare('SELECT COUNT(*) AS irCount FROM ir_remotes').get();
  if (irCount === 0) {
    const insIr = database.prepare(`
      INSERT INTO ir_remotes (name, room, device_type, bridge_topic, buttons_json)
      VALUES (?, ?, ?, 'matter_bridge', ?)
    `);

    insIr.run(
      'Living Room TV (Sample)',
      'Living Room',
      'tv',
      JSON.stringify([
        { label: 'Power', command: 'IRsend', payload: { Protocol: 'NEC', Bits: 32, Data: '0x20DF10EF' } },
        { label: 'Vol +', command: 'IRsend', payload: { Protocol: 'NEC', Bits: 32, Data: '0x20DF40BF' } },
        { label: 'Vol -', command: 'IRsend', payload: { Protocol: 'NEC', Bits: 32, Data: '0x20DFC03F' } },
        { label: 'Mute', command: 'IRsend', payload: { Protocol: 'NEC', Bits: 32, Data: '0x20DF906F' } },
      ])
    );

    insIr.run(
      'Living Room AC (Sample)',
      'Living Room',
      'ac',
      JSON.stringify([
        { label: 'Cool 24°C', command: 'IRhvac', payload: { Vendor: 'DAIKIN', Power: 'On', Mode: 'Cool', FanSpeed: 'Auto', Temp: 24 } },
        { label: 'Cool 22°C', command: 'IRhvac', payload: { Vendor: 'DAIKIN', Power: 'On', Mode: 'Cool', FanSpeed: 'High', Temp: 22 } },
        { label: 'AC OFF', command: 'IRhvac', payload: { Vendor: 'DAIKIN', Power: 'Off' } },
      ])
    );
  }
}

/**
 * Returns unallocated Matter endpoint names from the b1_r1..b8_r4 pool.
 * @param {number} needed
 * @returns {string[]}
 */
function getAvailableMatterEndpoints(needed = 4) {
  const rows = getDb().prepare('SELECT matter_endpoint FROM relays WHERE matter_endpoint IS NOT NULL').all();
  const used = new Set(rows.map((r) => r.matter_endpoint));
  const free = ALL_RESERVED_ENDPOINTS.filter((ep) => !used.has(ep));
  return free.slice(0, needed);
}

/**
 * Fetches all boards along with their nested relays ordered by board ID and channel.
 */
function getAllBoardsWithRelays() {
  const database = getDb();
  const boards = database.prepare('SELECT * FROM boards ORDER BY id ASC').all();
  const relays = database.prepare('SELECT * FROM relays ORDER BY board_id ASC, channel ASC').all();

  const relayMap = new Map();
  for (const relay of relays) {
    if (!relayMap.has(relay.board_id)) {
      relayMap.set(relay.board_id, []);
    }
    relayMap.get(relay.board_id).push(relay);
  }

  return boards.map((board) => ({
    ...board,
    online: Boolean(board.online),
    relays: (relayMap.get(board.id) || []).map((r) => ({
      ...r,
      state: Boolean(r.state),
    })),
  }));
}

function getBoardById(id) {
  const board = getDb().prepare('SELECT * FROM boards WHERE id = ?').get(id);
  if (!board) return null;
  const relays = getDb().prepare('SELECT * FROM relays WHERE board_id = ? ORDER BY channel ASC').all(id);
  return {
    ...board,
    online: Boolean(board.online),
    relays: relays.map((r) => ({ ...r, state: Boolean(r.state) })),
  };
}

function getBoardByTopic(mqttTopic) {
  return getDb().prepare('SELECT * FROM boards WHERE mqtt_topic = ?').get(mqttTopic) || null;
}

/**
 * Dynamically creates a new ESP8266/ESP32 board and its relay channels.
 */
function createBoard({ name, room, mqtt_topic, location_type = 'local', relay_count = 4, relays = [] }) {
  const database = getDb();
  const count = Math.min(Math.max(Number(relay_count) || 4, 1), 8);
  const freeEndpoints = getAvailableMatterEndpoints(count);

  const insertBoard = database.prepare(`
    INSERT INTO boards (name, room, mqtt_topic, location_type, relay_count)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertRelay = database.prepare(`
    INSERT INTO relays (board_id, channel, name, icon, matter_endpoint)
    VALUES (?, ?, ?, ?, ?)
  `);

  const tx = database.transaction(() => {
    const result = insertBoard.run(name.trim(), (room || 'General').trim(), mqtt_topic.trim(), location_type, count);
    const boardId = result.lastInsertRowid;

    for (let ch = 1; ch <= count; ch += 1) {
      const custom = relays.find((r) => Number(r.channel) === ch) || {};
      const relayName = (custom.name || `${name.trim()} Switch ${ch}`).trim();
      const icon = custom.icon || 'bulb';
      // Explicit null keeps it unmapped; undefined auto-assigns from reserved pool
      const matterEp = custom.matter_endpoint !== undefined
        ? (custom.matter_endpoint || null)
        : (freeEndpoints[ch - 1] || null);

      insertRelay.run(boardId, ch, relayName, icon, matterEp);
    }

    return boardId;
  });

  const newId = tx();
  return getBoardById(newId);
}

function updateBoard(id, updates) {
  const existing = getDb().prepare('SELECT * FROM boards WHERE id = ?').get(id);
  if (!existing) return null;

  const next = {
    name: updates.name !== undefined ? String(updates.name).trim() : existing.name,
    room: updates.room !== undefined ? String(updates.room).trim() : existing.room,
    mqtt_topic: updates.mqtt_topic !== undefined ? String(updates.mqtt_topic).trim() : existing.mqtt_topic,
    location_type: updates.location_type !== undefined ? updates.location_type : existing.location_type,
  };

  getDb().prepare(`
    UPDATE boards
    SET name = ?, room = ?, mqtt_topic = ?, location_type = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(next.name, next.room, next.mqtt_topic, next.location_type, id);

  return getBoardById(id);
}

function deleteBoard(id) {
  const info = getDb().prepare('DELETE FROM boards WHERE id = ?').run(id);
  return info.changes > 0;
}

function getRelayById(id) {
  const row = getDb().prepare(`
    SELECT r.*, b.mqtt_topic, b.name AS board_name, b.room, b.online AS board_online, b.location_type
    FROM relays r
    JOIN boards b ON b.id = r.board_id
    WHERE r.id = ?
  `).get(id);
  if (!row) return null;
  return { ...row, state: Boolean(row.state), board_online: Boolean(row.board_online) };
}

function getRelayByMatterEndpoint(endpointName) {
  const row = getDb().prepare(`
    SELECT r.*, b.mqtt_topic, b.name AS board_name, b.room, b.online AS board_online
    FROM relays r
    JOIN boards b ON b.id = r.board_id
    WHERE r.matter_endpoint = ?
  `).get(endpointName);
  if (!row) return null;
  return { ...row, state: Boolean(row.state), board_online: Boolean(row.board_online) };
}

function getRelayByBoardAndChannel(mqttTopic, channel) {
  const row = getDb().prepare(`
    SELECT r.*, b.mqtt_topic, b.name AS board_name, b.room, b.online AS board_online
    FROM relays r
    JOIN boards b ON b.id = r.board_id
    WHERE b.mqtt_topic = ? AND r.channel = ?
  `).get(mqttTopic, Number(channel));
  if (!row) return null;
  return { ...row, state: Boolean(row.state), board_online: Boolean(row.board_online) };
}

function updateRelay(id, updates) {
  const existing = getDb().prepare('SELECT * FROM relays WHERE id = ?').get(id);
  if (!existing) return null;

  const next = {
    name: updates.name !== undefined ? String(updates.name).trim() : existing.name,
    icon: updates.icon !== undefined ? String(updates.icon).trim() : existing.icon,
    matter_endpoint: updates.matter_endpoint !== undefined
      ? (updates.matter_endpoint ? String(updates.matter_endpoint).trim() : null)
      : existing.matter_endpoint,
  };

  getDb().prepare(`
    UPDATE relays
    SET name = ?, icon = ?, matter_endpoint = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(next.name, next.icon, next.matter_endpoint, id);

  return getRelayById(id);
}

/**
 * Updates relay state in SQLite when MQTT confirmation arrives.
 * Also marks the parent board online and updates last_seen.
 */
function setRelayStateByBoardTopic(mqttTopic, channel, isOn, source = 'mqtt') {
  const database = getDb();
  const relay = getRelayByBoardAndChannel(mqttTopic, channel);
  if (!relay) return null;

  const stateInt = isOn ? 1 : 0;
  const previousState = relay.state ? 1 : 0;

  const tx = database.transaction(() => {
    database.prepare(`
      UPDATE relays SET state = ?, updated_at = datetime('now') WHERE id = ?
    `).run(stateInt, relay.id);

    database.prepare(`
      UPDATE boards SET online = 1, last_seen = datetime('now'), updated_at = datetime('now') WHERE id = ?
    `).run(relay.board_id);

    if (previousState !== stateInt) {
      database.prepare(`
        INSERT INTO activity_logs (relay_id, board_topic, channel, action, source)
        VALUES (?, ?, ?, ?, ?)
      `).run(relay.id, mqttTopic, Number(channel), stateInt ? 'ON' : 'OFF', source);
    }
  });

  tx();
  return getRelayById(relay.id);
}

function setBoardOnlineStatus(mqttTopic, isOnline, ipAddress = null) {
  const database = getDb();
  const board = getBoardByTopic(mqttTopic);
  if (!board) return null;

  const onlineInt = isOnline ? 1 : 0;
  const nextIp = ipAddress || board.ip_address;

  database.prepare(`
    UPDATE boards
    SET online = ?, ip_address = ?, last_seen = datetime('now'), updated_at = datetime('now')
    WHERE id = ?
  `).run(onlineInt, nextIp, board.id);

  if (Boolean(board.online) !== Boolean(isOnline)) {
    database.prepare(`
      INSERT INTO activity_logs (board_topic, action, source)
      VALUES (?, ?, 'mqtt')
    `).run(mqttTopic, isOnline ? 'ONLINE' : 'OFFLINE');
  }

  return getBoardById(board.id);
}

// =============================================================================
// Schedules CRUD
// =============================================================================

function getSchedules() {
  const rows = getDb().prepare(`
    SELECT s.*, r.name AS relay_name, r.channel, b.name AS board_name, b.mqtt_topic, b.room
    FROM schedules s
    JOIN relays r ON r.id = s.relay_id
    JOIN boards b ON b.id = r.board_id
    ORDER BY s.id ASC
  `).all();
  return rows.map((row) => ({ ...row, enabled: Boolean(row.enabled) }));
}

function getScheduleById(id) {
  const row = getDb().prepare(`
    SELECT s.*, r.name AS relay_name, r.channel, b.name AS board_name, b.mqtt_topic, b.room
    FROM schedules s
    JOIN relays r ON r.id = s.relay_id
    JOIN boards b ON b.id = r.board_id
    WHERE s.id = ?
  `).get(id);
  return row ? { ...row, enabled: Boolean(row.enabled) } : null;
}

function createSchedule({ relay_id, name, cron_expression, action = 'ON', enabled = true }) {
  const info = getDb().prepare(`
    INSERT INTO schedules (relay_id, name, cron_expression, action, enabled)
    VALUES (?, ?, ?, ?, ?)
  `).run(Number(relay_id), name.trim(), cron_expression.trim(), action.toUpperCase(), enabled ? 1 : 0);
  return getScheduleById(info.lastInsertRowid);
}

function updateSchedule(id, updates) {
  const existing = getDb().prepare('SELECT * FROM schedules WHERE id = ?').get(id);
  if (!existing) return null;

  const next = {
    relay_id: updates.relay_id !== undefined ? Number(updates.relay_id) : existing.relay_id,
    name: updates.name !== undefined ? String(updates.name).trim() : existing.name,
    cron_expression: updates.cron_expression !== undefined ? String(updates.cron_expression).trim() : existing.cron_expression,
    action: updates.action !== undefined ? String(updates.action).toUpperCase() : existing.action,
    enabled: updates.enabled !== undefined ? (updates.enabled ? 1 : 0) : existing.enabled,
  };

  getDb().prepare(`
    UPDATE schedules
    SET relay_id = ?, name = ?, cron_expression = ?, action = ?, enabled = ?
    WHERE id = ?
  `).run(next.relay_id, next.name, next.cron_expression, next.action, next.enabled, id);

  return getScheduleById(id);
}

function markScheduleRun(id) {
  getDb().prepare(`UPDATE schedules SET last_run = datetime('now') WHERE id = ?`).run(id);
}

function deleteSchedule(id) {
  const info = getDb().prepare('DELETE FROM schedules WHERE id = ?').run(id);
  return info.changes > 0;
}

// =============================================================================
// Activity Logs
// =============================================================================

function addLog({ relay_id = null, board_topic = null, channel = null, action, source, details = null }) {
  getDb().prepare(`
    INSERT INTO activity_logs (relay_id, board_topic, channel, action, source, details)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(relay_id, board_topic, channel, action, source, details);
}

function getRecentLogs(limit = 50) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  return getDb().prepare(`
    SELECT l.*, r.name AS relay_name, b.room
    FROM activity_logs l
    LEFT JOIN relays r ON r.id = l.relay_id
    LEFT JOIN boards b ON b.mqtt_topic = l.board_topic
    ORDER BY l.id DESC
    LIMIT ?
  `).all(safeLimit);
}

function getAllRelays() {
  return getDb().prepare(`
    SELECT r.*, b.mqtt_topic, b.name AS board_name, b.room, b.online AS board_online
    FROM relays r
    JOIN boards b ON b.id = r.board_id
    ORDER BY r.board_id ASC, r.channel ASC
  `).all().map((r) => ({ ...r, state: Boolean(r.state), board_online: Boolean(r.board_online) }));
}

// =============================================================================
// Scenes CRUD
// =============================================================================

function getScenes() {
  const database = getDb();
  const scenes = database.prepare('SELECT * FROM scenes ORDER BY id ASC').all();
  const actions = database.prepare(`
    SELECT sa.*, r.name AS relay_name, r.channel, b.mqtt_topic, b.room
    FROM scene_actions sa
    JOIN relays r ON r.id = sa.relay_id
    JOIN boards b ON b.id = r.board_id
    ORDER BY sa.id ASC
  `).all();

  const map = new Map();
  for (const act of actions) {
    if (!map.has(act.scene_id)) map.set(act.scene_id, []);
    map.get(act.scene_id).push(act);
  }

  return scenes.map((s) => ({
    ...s,
    actions: map.get(s.id) || [],
  }));
}

function getSceneById(id) {
  const scene = getDb().prepare('SELECT * FROM scenes WHERE id = ?').get(Number(id));
  if (!scene) return null;
  const actions = getDb().prepare(`
    SELECT sa.*, r.name AS relay_name, r.channel, b.mqtt_topic, b.room
    FROM scene_actions sa
    JOIN relays r ON r.id = sa.relay_id
    JOIN boards b ON b.id = r.board_id
    WHERE sa.scene_id = ?
    ORDER BY sa.id ASC
  `).all(Number(id));
  return { ...scene, actions };
}

function createScene({ name, icon = 'sparkles', description = '', actions = [] }) {
  const database = getDb();
  const tx = database.transaction(() => {
    const info = database.prepare(`
      INSERT INTO scenes (name, icon, description) VALUES (?, ?, ?)
    `).run(name.trim(), icon, description.trim());
    const sceneId = info.lastInsertRowid;

    const insAct = database.prepare(`
      INSERT INTO scene_actions (scene_id, relay_id, action) VALUES (?, ?, ?)
    `);
    for (const act of actions) {
      insAct.run(sceneId, Number(act.relay_id), String(act.action || 'ON').toUpperCase());
    }
    return sceneId;
  });

  return getSceneById(tx());
}

function deleteScene(id) {
  return getDb().prepare('DELETE FROM scenes WHERE id = ?').run(Number(id)).changes > 0;
}

// =============================================================================
// Sensor Readings (Energy & Water Tank) + Automation Rules
// =============================================================================

function recordSensorReading(reading) {
  const database = getDb();
  const board = getBoardByTopic(reading.board_topic);

  database.prepare(`
    INSERT INTO sensor_readings (
      board_id, board_topic, sensor_type, voltage, current_a, power_w, energy_kwh, tank_percent, distance_cm
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    board ? board.id : null,
    reading.board_topic,
    reading.sensor_type,
    reading.voltage ?? null,
    reading.current_a ?? null,
    reading.power_w ?? null,
    reading.energy_kwh ?? null,
    reading.tank_percent ?? null,
    reading.distance_cm ?? null
  );

  // Keep sensor_readings compact (last 500 records per topic+type)
  database.prepare(`
    DELETE FROM sensor_readings
    WHERE id NOT IN (
      SELECT id FROM sensor_readings
      WHERE board_topic = ? AND sensor_type = ?
      ORDER BY id DESC LIMIT 500
    ) AND board_topic = ? AND sensor_type = ?
  `).run(reading.board_topic, reading.sensor_type, reading.board_topic, reading.sensor_type);
}

function getLatestSensors() {
  const energy = getDb().prepare(`
    SELECT sr.* FROM sensor_readings sr
    INNER JOIN (
      SELECT board_topic, MAX(id) AS max_id
      FROM sensor_readings WHERE sensor_type = 'energy'
      GROUP BY board_topic
    ) latest ON sr.id = latest.max_id
    ORDER BY sr.board_topic ASC
  `).all();

  const tank = getDb().prepare(`
    SELECT sr.* FROM sensor_readings sr
    INNER JOIN (
      SELECT board_topic, MAX(id) AS max_id
      FROM sensor_readings WHERE sensor_type = 'tank'
      GROUP BY board_topic
    ) latest ON sr.id = latest.max_id
    ORDER BY sr.board_topic ASC
  `).all();

  const historyEnergy = getDb().prepare(`
    SELECT * FROM sensor_readings WHERE sensor_type = 'energy' ORDER BY id DESC LIMIT 30
  `).all().reverse();

  return { energy, tank, historyEnergy };
}

function getAutomationRules() {
  return getDb().prepare(`
    SELECT ar.*, r.name AS relay_name, r.channel, b.mqtt_topic AS target_board_topic
    FROM automation_rules ar
    LEFT JOIN relays r ON r.id = ar.target_relay_id
    LEFT JOIN boards b ON b.id = r.board_id
    ORDER BY ar.id ASC
  `).all().map((row) => ({ ...row, enabled: Boolean(row.enabled) }));
}

function getRulesByBoardAndType(boardTopic, ruleType) {
  return getDb().prepare(`
    SELECT * FROM automation_rules
    WHERE board_topic = ? AND rule_type = ? AND enabled = 1
  `).all(boardTopic, ruleType);
}

function updateAutomationRule(id, updates) {
  const existing = getDb().prepare('SELECT * FROM automation_rules WHERE id = ?').get(Number(id));
  if (!existing) return null;

  const next = {
    name: updates.name !== undefined ? String(updates.name).trim() : existing.name,
    board_topic: updates.board_topic !== undefined ? String(updates.board_topic).trim() : existing.board_topic,
    threshold_value: updates.threshold_value !== undefined ? Number(updates.threshold_value) : existing.threshold_value,
    target_relay_id: updates.target_relay_id !== undefined ? (updates.target_relay_id ? Number(updates.target_relay_id) : null) : existing.target_relay_id,
    tank_empty_cm: updates.tank_empty_cm !== undefined ? Number(updates.tank_empty_cm) : existing.tank_empty_cm,
    tank_full_cm: updates.tank_full_cm !== undefined ? Number(updates.tank_full_cm) : existing.tank_full_cm,
    enabled: updates.enabled !== undefined ? (updates.enabled ? 1 : 0) : existing.enabled,
  };

  getDb().prepare(`
    UPDATE automation_rules
    SET name = ?, board_topic = ?, threshold_value = ?, target_relay_id = ?, tank_empty_cm = ?, tank_full_cm = ?, enabled = ?
    WHERE id = ?
  `).run(
    next.name,
    next.board_topic,
    next.threshold_value,
    next.target_relay_id,
    next.tank_empty_cm,
    next.tank_full_cm,
    next.enabled,
    Number(id)
  );

  return getAutomationRules().find((r) => r.id === Number(id)) || null;
}

function markRuleTriggered(id) {
  getDb().prepare(`UPDATE automation_rules SET last_triggered = datetime('now') WHERE id = ?`).run(Number(id));
}

// =============================================================================
// IR Remotes CRUD (ESP32-S3 IR Blaster)
// =============================================================================

function getIrRemotes() {
  return getDb().prepare('SELECT * FROM ir_remotes ORDER BY id ASC').all().map((row) => ({
    ...row,
    buttons: (() => {
      try {
        return JSON.parse(row.buttons_json || '[]');
      } catch {
        return [];
      }
    })(),
  }));
}

function getIrRemoteById(id) {
  const row = getDb().prepare('SELECT * FROM ir_remotes WHERE id = ?').get(Number(id));
  if (!row) return null;
  let buttons = [];
  try {
    buttons = JSON.parse(row.buttons_json || '[]');
  } catch {
    buttons = [];
  }
  return { ...row, buttons };
}

function createIrRemote({ name, room = 'Living Room', device_type = 'tv', bridge_topic = 'matter_bridge', buttons = [] }) {
  const info = getDb().prepare(`
    INSERT INTO ir_remotes (name, room, device_type, bridge_topic, buttons_json)
    VALUES (?, ?, ?, ?, ?)
  `).run(name.trim(), room.trim(), device_type, bridge_topic.trim(), JSON.stringify(buttons));
  return getIrRemoteById(info.lastInsertRowid);
}

function updateIrRemote(id, updates) {
  const existing = getIrRemoteById(id);
  if (!existing) return null;

  const next = {
    name: updates.name !== undefined ? String(updates.name).trim() : existing.name,
    room: updates.room !== undefined ? String(updates.room).trim() : existing.room,
    device_type: updates.device_type !== undefined ? updates.device_type : existing.device_type,
    bridge_topic: updates.bridge_topic !== undefined ? String(updates.bridge_topic).trim() : existing.bridge_topic,
    buttons_json: updates.buttons !== undefined ? JSON.stringify(updates.buttons) : existing.buttons_json,
  };

  getDb().prepare(`
    UPDATE ir_remotes
    SET name = ?, room = ?, device_type = ?, bridge_topic = ?, buttons_json = ?
    WHERE id = ?
  `).run(next.name, next.room, next.device_type, next.bridge_topic, next.buttons_json, Number(id));

  return getIrRemoteById(id);
}

function deleteIrRemote(id) {
  return getDb().prepare('DELETE FROM ir_remotes WHERE id = ?').run(Number(id)).changes > 0;
}

module.exports = {
  ALL_RESERVED_ENDPOINTS,
  initDatabase,
  getDb,
  closeDatabase,
  getAvailableMatterEndpoints,
  getAllBoardsWithRelays,
  getAllRelays,
  getBoardById,
  getBoardByTopic,
  createBoard,
  updateBoard,
  deleteBoard,
  getRelayById,
  getRelayByMatterEndpoint,
  getRelayByBoardAndChannel,
  updateRelay,
  setRelayStateByBoardTopic,
  setBoardOnlineStatus,
  getSchedules,
  getScheduleById,
  createSchedule,
  updateSchedule,
  markScheduleRun,
  deleteSchedule,
  addLog,
  getRecentLogs,
  getScenes,
  getSceneById,
  createScene,
  deleteScene,
  recordSensorReading,
  getLatestSensors,
  getAutomationRules,
  getRulesByBoardAndType,
  updateAutomationRule,
  markRuleTriggered,
  getIrRemotes,
  getIrRemoteById,
  createIrRemote,
  updateIrRemote,
  deleteIrRemote,
};
