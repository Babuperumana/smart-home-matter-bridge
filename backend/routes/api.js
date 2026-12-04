'use strict';

const crypto = require('crypto');
const express = require('express');
const db = require('../database');
const mqttClient = require('../mqttClient');
const scheduler = require('../scheduler');
const watchdog = require('../watchdog');
const backups = require('../backups');

const router = express.Router();

/**
 * Constant-time API key comparison to prevent timing side-channel leaks.
 */
function safeCompareKeys(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided), 'utf8');
  const b = Buffer.from(String(expected), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractApiKey(req) {
  if (req.headers['x-api-key']) return req.headers['x-api-key'];
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

// Lightweight in-memory rate limiter & failed-auth brute-force protection
const rateWindowMap = new Map();
const authFailureMap = new Map();

function isValidTopicName(val) {
  return /^[a-zA-Z0-9_-]{2,40}$/.test(String(val || '').trim());
}

function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function apiRateLimiter(req, res, next) {
  const ip = getClientIp(req);
  const now = Date.now();
  const windowMs = 60 * 1000;
  const maxRequests = 120;

  let entry = rateWindowMap.get(ip);
  if (!entry || now > entry.resetAt) {
    entry = { count: 0, resetAt: now + windowMs };
    rateWindowMap.set(ip, entry);
  }
  entry.count += 1;

  if (entry.count > maxRequests) {
    return res.status(429).json({
      success: false,
      error: 'Too many requests. Please slow down.',
    });
  }
  return next();
}

/**
 * API Key middleware protecting all control, device management, and status routes.
 */
function requireApiKey(req, res, next) {
  const configuredKey = process.env.API_KEY;
  if (!configuredKey) {
    return res.status(500).json({
      success: false,
      error: 'Server misconfiguration: API_KEY is not set in environment variables.',
    });
  }

  const ip = getClientIp(req);
  const now = Date.now();
  const failRecord = authFailureMap.get(ip);
  if (failRecord && now < failRecord.lockedUntil) {
    return res.status(429).json({
      success: false,
      error: 'Too many failed authentication attempts. Try again later.',
    });
  }

  const providedKey = extractApiKey(req);
  if (!safeCompareKeys(providedKey, configuredKey)) {
    const prev = failRecord && now < failRecord.windowEnd ? failRecord : { count: 0, windowEnd: now + 15 * 60 * 1000, lockedUntil: 0 };
    prev.count += 1;
    if (prev.count >= 15) {
      prev.lockedUntil = now + 15 * 60 * 1000;
    }
    authFailureMap.set(ip, prev);

    return res.status(401).json({
      success: false,
      error: 'Unauthorized. Provide a valid x-api-key header or Bearer token.',
    });
  }

  authFailureMap.delete(ip);
  return next();
}

// =============================================================================
// Public Health Check (Used by Docker & Coolify healthchecks)
// =============================================================================
router.get('/health', (req, res) => {
  const boards = db.getAllBoardsWithRelays();
  const onlineBoards = boards.filter((b) => b.online).length;
  res.json({
    success: true,
    status: 'ok',
    mqttConnected: mqttClient.isMqttConnected(),
    boardsTotal: boards.length,
    boardsOnline: onlineBoards,
    activeSchedules: scheduler.getActiveJobCount(),
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

// Protect all routes below this line with rate limiting & API key
router.use(apiRateLimiter);
router.use(requireApiKey);

// =============================================================================
// GET /api/status - Live state snapshot (Used by Web UI, WhatsApp & Telegram bots)
// Optional query filters: ?room=Living+Room or ?topic=board1
// =============================================================================
router.get('/status', (req, res) => {
  const { room, topic } = req.query;
  let boards = db.getAllBoardsWithRelays();

  if (topic) {
    boards = boards.filter((b) => b.mqtt_topic.toLowerCase() === String(topic).toLowerCase());
  }
  if (room) {
    boards = boards.filter((b) => b.room.toLowerCase().includes(String(room).toLowerCase()));
  }

  const totalRelays = boards.reduce((sum, b) => sum + b.relays.length, 0);
  const activeRelays = boards.reduce((sum, b) => sum + b.relays.filter((r) => r.state).length, 0);

  res.json({
    success: true,
    mqttConnected: mqttClient.isMqttConnected(),
    matterBridgeUrl: process.env.MATTER_BRIDGE_URL || null,
    summary: {
      boards: boards.length,
      onlineBoards: boards.filter((b) => b.online).length,
      totalRelays,
      activeRelays,
    },
    availableMatterEndpoints: db.getAvailableMatterEndpoints(80),
    boards,
  });
});

// =============================================================================
// POST /api/control - Unified Switch Control (Web UI, WhatsApp Bot, Telegram Bot)
// Accepts any of:
//   1) { relay_id: 1, state: "ON" }
//   2) { topic: "board1", channel: 1, state: "TOGGLE" }
//   3) { matter_endpoint: "b1_r1", state: "OFF" }
// =============================================================================
router.post('/control', (req, res) => {
  try {
    const { relay_id, topic, channel, matter_endpoint, state, source } = req.body || {};

    const normalizedAction = mqttClient.normalizeCommandAction(state);
    if (!normalizedAction) {
      return res.status(400).json({
        success: false,
        error: "Invalid 'state'. Use 'ON', 'OFF', 'TOGGLE', 1, 0, true, or false.",
      });
    }

    let relay = null;
    if (relay_id !== undefined && relay_id !== null) {
      relay = db.getRelayById(Number(relay_id));
    } else if (matter_endpoint) {
      relay = db.getRelayByMatterEndpoint(String(matter_endpoint).trim());
    } else if (topic && channel !== undefined) {
      relay = db.getRelayByBoardAndChannel(String(topic).trim(), Number(channel));
    } else {
      return res.status(400).json({
        success: false,
        error: "Provide 'relay_id', 'matter_endpoint', or both 'topic' and 'channel'.",
      });
    }

    if (!relay) {
      return res.status(404).json({
        success: false,
        error: 'Target relay not found in database.',
      });
    }

    const triggerSource = ['web', 'api', 'whatsapp', 'telegram', 'schedule'].includes(source)
      ? source
      : 'api';

    const dispatched = mqttClient.publishRelayCommand(
      relay.mqtt_topic,
      relay.channel,
      normalizedAction,
      triggerSource
    );

    return res.json({
      success: true,
      message: `Command ${dispatched.payload} sent to ${relay.name} (${relay.mqtt_topic} CH${relay.channel})`,
      command: dispatched,
      relay,
    });
  } catch (err) {
    const statusCode = err.message.includes('disconnected') ? 503 : 500;
    return res.status(statusCode).json({
      success: false,
      error: err.message,
    });
  }
});

// =============================================================================
// Device & Relay Management (Dynamic Add/Edit/Delete without server restart)
// =============================================================================
router.get('/devices', (req, res) => {
  res.json({
    success: true,
    boards: db.getAllBoardsWithRelays(),
    availableMatterEndpoints: db.getAvailableMatterEndpoints(80),
  });
});

router.post('/devices', (req, res) => {
  try {
    const { name, room, mqtt_topic, location_type, relay_count, relays } = req.body || {};

    if (!name || !mqtt_topic) {
      return res.status(400).json({
        success: false,
        error: "Both 'name' and 'mqtt_topic' are required.",
      });
    }

    if (!/^[a-zA-Z0-9_-]{2,40}$/.test(String(mqtt_topic).trim())) {
      return res.status(400).json({
        success: false,
        error: 'mqtt_topic must be 2-40 characters (letters, numbers, hyphens, underscores only).',
      });
    }

    if (location_type && !['local', 'remote'].includes(location_type)) {
      return res.status(400).json({
        success: false,
        error: "location_type must be 'local' or 'remote'.",
      });
    }

    const board = db.createBoard({
      name,
      room: room || 'General',
      mqtt_topic,
      location_type: location_type || 'local',
      relay_count: relay_count || 4,
      relays: Array.isArray(relays) ? relays : [],
    });

    // Query initial state immediately if board is already connected to Mosquitto
    mqttClient.requestBoardState(board.mqtt_topic);

    const io = req.app.get('io');
    if (io) io.emit('devices:changed');

    return res.status(201).json({
      success: true,
      board,
    });
  } catch (err) {
    if (err.message && err.message.includes('UNIQUE constraint failed')) {
      return res.status(409).json({
        success: false,
        error: 'A board with that mqtt_topic or matter_endpoint already exists.',
      });
    }
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/devices/:id', (req, res) => {
  try {
    const boardId = Number(req.params.id);
    const { name, room, mqtt_topic, location_type } = req.body || {};

    if (mqtt_topic !== undefined && !/^[a-zA-Z0-9_-]{2,40}$/.test(String(mqtt_topic).trim())) {
      return res.status(400).json({
        success: false,
        error: 'mqtt_topic must be 2-40 characters (letters, numbers, hyphens, underscores only).',
      });
    }

    const updated = db.updateBoard(boardId, { name, room, mqtt_topic, location_type });
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Board not found.' });
    }

    const io = req.app.get('io');
    if (io) io.emit('devices:changed');

    return res.json({ success: true, board: updated });
  } catch (err) {
    if (err.message && err.message.includes('UNIQUE constraint failed')) {
      return res.status(409).json({ success: false, error: 'mqtt_topic already in use.' });
    }
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/devices/:id', (req, res) => {
  const boardId = Number(req.params.id);
  const existing = db.getBoardById(boardId);
  if (!existing) {
    return res.status(404).json({ success: false, error: 'Board not found.' });
  }

  // Stop any cron jobs belonging to relays on this board before deletion
  const schedules = db.getSchedules();
  for (const s of schedules) {
    if (existing.relays.some((r) => r.id === s.relay_id)) {
      scheduler.removeScheduleJob(s.id);
    }
  }

  db.deleteBoard(boardId);
  const io = req.app.get('io');
  if (io) io.emit('devices:changed');

  return res.json({ success: true, deletedId: boardId });
});

router.post('/devices/:id/sync', (req, res) => {
  const board = db.getBoardById(Number(req.params.id));
  if (!board) {
    return res.status(404).json({ success: false, error: 'Board not found.' });
  }
  mqttClient.requestBoardState(board.mqtt_topic);
  return res.json({ success: true, message: `Requested state sync for ${board.mqtt_topic}` });
});

router.put('/relays/:id', (req, res) => {
  try {
    const relayId = Number(req.params.id);
    const { name, icon, matter_endpoint } = req.body || {};

    if (matter_endpoint !== undefined && matter_endpoint !== null && String(matter_endpoint).trim() !== '') {
      if (!isValidTopicName(matter_endpoint)) {
        return res.status(400).json({
          success: false,
          error: 'matter_endpoint must be 2-40 characters (letters, numbers, hyphens, underscores only).',
        });
      }
    }

    const updated = db.updateRelay(relayId, { name, icon, matter_endpoint });
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Relay not found.' });
    }

    const io = req.app.get('io');
    if (io) io.emit('devices:changed');

    return res.json({ success: true, relay: updated });
  } catch (err) {
    if (err.message && err.message.includes('UNIQUE constraint failed')) {
      return res.status(409).json({
        success: false,
        error: 'That Matter endpoint name is already assigned to another relay.',
      });
    }
    return res.status(500).json({ success: false, error: err.message });
  }
});

// =============================================================================
// Cron Schedules CRUD
// =============================================================================
router.get('/schedules', (req, res) => {
  res.json({
    success: true,
    timezone: process.env.TZ || 'Asia/Kolkata',
    schedules: db.getSchedules(),
  });
});

router.post('/schedules', (req, res) => {
  const { relay_id, name, cron_expression, action, enabled } = req.body || {};

  if (!relay_id || !name || !cron_expression) {
    return res.status(400).json({
      success: false,
      error: "Fields 'relay_id', 'name', and 'cron_expression' are required.",
    });
  }

  if (!scheduler.isValidCron(cron_expression)) {
    return res.status(400).json({
      success: false,
      error: `Invalid cron expression '${cron_expression}'. Expected 5-field cron (e.g., '30 18 * * *').`,
    });
  }

  const normalizedAction = String(action || 'ON').toUpperCase();
  if (!['ON', 'OFF', 'TOGGLE'].includes(normalizedAction)) {
    return res.status(400).json({ success: false, error: "action must be 'ON', 'OFF', or 'TOGGLE'." });
  }

  const relay = db.getRelayById(Number(relay_id));
  if (!relay) {
    return res.status(404).json({ success: false, error: 'Referenced relay not found.' });
  }

  const schedule = db.createSchedule({
    relay_id,
    name,
    cron_expression,
    action: normalizedAction,
    enabled: enabled !== undefined ? Boolean(enabled) : true,
  });

  scheduler.registerSchedule(schedule);

  const io = req.app.get('io');
  if (io) io.emit('schedules:changed');

  return res.status(201).json({ success: true, schedule });
});

router.put('/schedules/:id', (req, res) => {
  const id = Number(req.params.id);
  const { relay_id, name, cron_expression, action, enabled } = req.body || {};

  if (cron_expression !== undefined && !scheduler.isValidCron(cron_expression)) {
    return res.status(400).json({
      success: false,
      error: `Invalid cron expression '${cron_expression}'.`,
    });
  }

  if (action !== undefined && !['ON', 'OFF', 'TOGGLE'].includes(String(action).toUpperCase())) {
    return res.status(400).json({ success: false, error: "action must be 'ON', 'OFF', or 'TOGGLE'." });
  }

  const updated = db.updateSchedule(id, { relay_id, name, cron_expression, action, enabled });
  if (!updated) {
    return res.status(404).json({ success: false, error: 'Schedule not found.' });
  }

  scheduler.registerSchedule(updated);

  const io = req.app.get('io');
  if (io) io.emit('schedules:changed');

  return res.json({ success: true, schedule: updated });
});

router.delete('/schedules/:id', (req, res) => {
  const id = Number(req.params.id);
  const deleted = db.deleteSchedule(id);
  if (!deleted) {
    return res.status(404).json({ success: false, error: 'Schedule not found.' });
  }

  scheduler.removeScheduleJob(id);

  const io = req.app.get('io');
  if (io) io.emit('schedules:changed');

  return res.json({ success: true, deletedId: id });
});

// =============================================================================
// Master All-OFF / Away Mode & Scenes
// =============================================================================
router.post('/control/all-off', (req, res) => {
  try {
    const { exclude_icons = [], source = 'scene' } = req.body || {};
    const excluded = new Set(Array.isArray(exclude_icons) ? exclude_icons : []);
    const relays = db.getAllRelays();
    let count = 0;

    for (const relay of relays) {
      if (excluded.has(relay.icon)) continue;
      mqttClient.publishRelayCommand(relay.mqtt_topic, relay.channel, 'OFF', source);
      count += 1;
    }

    return res.json({
      success: true,
      message: `Sent OFF command to ${count} switch(es).`,
      dispatchedCount: count,
    });
  } catch (err) {
    return res.status(503).json({ success: false, error: err.message });
  }
});

router.get('/scenes', (req, res) => {
  res.json({ success: true, scenes: db.getScenes() });
});

router.post('/scenes', (req, res) => {
  const { name, icon, description, actions } = req.body || {};
  if (!name || !Array.isArray(actions) || actions.length === 0) {
    return res.status(400).json({
      success: false,
      error: "Scene 'name' and at least one action in 'actions' are required.",
    });
  }

  for (const act of actions) {
    const relay = db.getRelayById(Number(act.relay_id));
    if (!relay) {
      return res.status(400).json({ success: false, error: `Invalid relay_id '${act.relay_id}' in scene actions.` });
    }
    const normalized = String(act.action || 'ON').toUpperCase();
    if (!['ON', 'OFF', 'TOGGLE'].includes(normalized)) {
      return res.status(400).json({ success: false, error: "Each scene action must be 'ON', 'OFF', or 'TOGGLE'." });
    }
  }

  const scene = db.createScene({ name, icon, description, actions });
  const io = req.app.get('io');
  if (io) io.emit('scenes:changed');

  return res.status(201).json({ success: true, scene });
});

router.delete('/scenes/:id', (req, res) => {
  const deleted = db.deleteScene(Number(req.params.id));
  if (!deleted) return res.status(404).json({ success: false, error: 'Scene not found.' });
  const io = req.app.get('io');
  if (io) io.emit('scenes:changed');
  return res.json({ success: true });
});

router.post('/scenes/:id/execute', (req, res) => {
  try {
    const scene = db.getSceneById(Number(req.params.id));
    if (!scene) return res.status(404).json({ success: false, error: 'Scene not found.' });

    const source = (req.body && req.body.source) || 'scene';
    for (const act of scene.actions) {
      mqttClient.publishRelayCommand(act.mqtt_topic, act.channel, act.action, source);
    }

    db.addLog({
      action: `SCENE:${scene.name}`,
      source,
      details: `Executed ${scene.actions.length} action(s)`,
    });

    const io = req.app.get('io');
    if (io) io.emit('scene:executed', { sceneId: scene.id, name: scene.name });

    return res.json({
      success: true,
      message: `Scene '${scene.name}' executed (${scene.actions.length} switches).`,
      scene,
    });
  } catch (err) {
    return res.status(503).json({ success: false, error: err.message });
  }
});

// =============================================================================
// Sensors (Energy PZEM-004T & Water Tank) + Automation Rules
// =============================================================================
router.get('/sensors', (req, res) => {
  res.json({
    success: true,
    ...db.getLatestSensors(),
    rules: db.getAutomationRules(),
  });
});

router.put('/automation/:id', (req, res) => {
  const { board_topic, threshold_value, tank_empty_cm, tank_full_cm, target_relay_id } = req.body || {};

  if (board_topic !== undefined && !isValidTopicName(board_topic)) {
    return res.status(400).json({ success: false, error: 'Invalid board_topic format.' });
  }
  for (const [k, v] of Object.entries({ threshold_value, tank_empty_cm, tank_full_cm })) {
    if (v !== undefined && !Number.isFinite(Number(v))) {
      return res.status(400).json({ success: false, error: `Field '${k}' must be a valid number.` });
    }
  }
  if (target_relay_id !== undefined && target_relay_id !== null && !db.getRelayById(Number(target_relay_id))) {
    return res.status(400).json({ success: false, error: 'Referenced target_relay_id not found.' });
  }

  const updated = db.updateAutomationRule(Number(req.params.id), req.body || {});
  if (!updated) {
    return res.status(404).json({ success: false, error: 'Automation rule not found.' });
  }
  return res.json({ success: true, rule: updated });
});

// =============================================================================
// ESP32-S3 IR Blaster (AC / TV / Custom Remotes)
// =============================================================================
router.get('/ir', (req, res) => {
  res.json({ success: true, remotes: db.getIrRemotes() });
});

router.post('/ir', (req, res) => {
  const { name, room, device_type, bridge_topic, buttons } = req.body || {};
  if (!name) return res.status(400).json({ success: false, error: "Remote 'name' is required." });

  const chosenType = device_type || 'tv';
  if (!['tv', 'ac', 'fan', 'custom'].includes(chosenType)) {
    return res.status(400).json({ success: false, error: "device_type must be 'tv', 'ac', 'fan', or 'custom'." });
  }
  const chosenBridge = bridge_topic || 'matter_bridge';
  if (!isValidTopicName(chosenBridge)) {
    return res.status(400).json({ success: false, error: 'Invalid bridge_topic format.' });
  }

  const remote = db.createIrRemote({
    name,
    room: room || 'Living Room',
    device_type: chosenType,
    bridge_topic: chosenBridge,
    buttons: Array.isArray(buttons) ? buttons : [],
  });
  return res.status(201).json({ success: true, remote });
});

router.put('/ir/:id', (req, res) => {
  const { device_type, bridge_topic } = req.body || {};
  if (device_type !== undefined && !['tv', 'ac', 'fan', 'custom'].includes(device_type)) {
    return res.status(400).json({ success: false, error: "device_type must be 'tv', 'ac', 'fan', or 'custom'." });
  }
  if (bridge_topic !== undefined && !isValidTopicName(bridge_topic)) {
    return res.status(400).json({ success: false, error: 'Invalid bridge_topic format.' });
  }
  const updated = db.updateIrRemote(Number(req.params.id), req.body || {});
  if (!updated) return res.status(404).json({ success: false, error: 'IR Remote not found.' });
  return res.json({ success: true, remote: updated });
});

router.delete('/ir/:id', (req, res) => {
  const deleted = db.deleteIrRemote(Number(req.params.id));
  if (!deleted) return res.status(404).json({ success: false, error: 'IR Remote not found.' });
  return res.json({ success: true });
});

router.post('/ir/:id/send', (req, res) => {
  try {
    const remote = db.getIrRemoteById(Number(req.params.id));
    if (!remote) return res.status(404).json({ success: false, error: 'IR Remote not found.' });

    const { buttonIndex, command, payload } = req.body || {};
    let targetCmd = command || 'IRsend';
    let targetPayload = payload;

    if (buttonIndex !== undefined) {
      const btn = remote.buttons[Number(buttonIndex)];
      if (!btn) return res.status(404).json({ success: false, error: 'Button index not found.' });
      targetCmd = btn.command || 'IRsend';
      targetPayload = btn.payload;
    }

    if (!targetPayload) {
      return res.status(400).json({ success: false, error: 'Missing IR payload or valid buttonIndex.' });
    }

    const dispatched = mqttClient.publishIrCommand(remote.bridge_topic, targetCmd, targetPayload);
    db.addLog({
      board_topic: remote.bridge_topic,
      action: `IR:${remote.name}`,
      source: 'ir',
      details: dispatched.payload,
    });

    return res.json({ success: true, dispatched });
  } catch (err) {
    return res.status(503).json({ success: false, error: err.message });
  }
});

// =============================================================================
// Auto Tasmota Config Backups (.dmp)
// =============================================================================
router.get('/backups', (req, res) => {
  res.json({ success: true, backups: backups.listBackups() });
});

router.post('/backups/run', async (req, res) => {
  const { boardId } = req.body || {};
  if (boardId) {
    const board = db.getBoardById(Number(boardId));
    if (!board) return res.status(404).json({ success: false, error: 'Board not found.' });
    const result = await backups.backupBoard(board);
    return res.json({ success: result.success, result });
  }
  const summary = await backups.backupAllBoards();
  return res.json({ success: true, ...summary });
});

router.get('/backups/download/:filename', (req, res) => {
  const filePath = backups.getBackupFilePath(req.params.filename);
  if (!filePath) return res.status(404).json({ success: false, error: 'Backup file not found.' });
  return res.download(filePath);
});

// =============================================================================
// Watchdog Test Alert
// =============================================================================
router.post('/alerts/test', async (req, res) => {
  const result = await watchdog.sendAlert({
    type: 'test_alert',
    title: 'Smart Home Hub Test Alert',
    message: 'Watchdog webhook test triggered from Smart Home Dashboard.',
  });
  return res.json({ success: true, result });
});

// =============================================================================
// Activity Logs
// =============================================================================
router.get('/logs', (req, res) => {
  const limit = Number(req.query.limit) || 50;
  res.json({
    success: true,
    logs: db.getRecentLogs(limit),
  });
});

module.exports = router;
module.exports.safeCompareKeys = safeCompareKeys;
