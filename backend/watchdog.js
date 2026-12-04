'use strict';

const db = require('./database');

let ioRef = null;
const offlineTimers = new Map();
const alertedOfflineBoards = new Set();
const alertCooldowns = new Map();

function getOfflineGraceMs() {
  const mins = Number(process.env.OFFLINE_ALERT_DELAY_MINUTES);
  const safeMins = Number.isFinite(mins) && mins >= 0 ? mins : 5;
  return safeMins * 60 * 1000;
}

function initWatchdog(io) {
  ioRef = io;
}

function stopWatchdog() {
  for (const timer of offlineTimers.values()) {
    clearTimeout(timer);
  }
  offlineTimers.clear();
}

/**
 * Dispatches an alert to SQLite logs, live WebSocket UI, and external Webhook (WhatsApp/Telegram).
 */
async function sendAlert({ type, title, message, boardTopic = null, data = {}, cooldownKey = null, cooldownMs = 60000 }) {
  if (cooldownKey) {
    const lastSent = alertCooldowns.get(cooldownKey) || 0;
    if (Date.now() - lastSent < cooldownMs) {
      return { skipped: true, reason: 'cooldown' };
    }
    alertCooldowns.set(cooldownKey, Date.now());
  }

  const alertObj = {
    type,
    title,
    message,
    boardTopic,
    data,
    timestamp: new Date().toISOString(),
  };

  try {
    db.addLog({
      board_topic: boardTopic,
      action: String(type || 'ALERT').toUpperCase(),
      source: 'watchdog',
      details: message,
    });
  } catch (err) {
    console.error('[Watchdog] Failed to write log:', err.message);
  }

  if (ioRef) {
    ioRef.emit('alert:triggered', alertObj);
  }

  const webhookUrl = process.env.ALERT_WEBHOOK_URL;
  if (!webhookUrl) {
    return { delivered: false, localOnly: true };
  }

  try {
    const headers = { 'Content-Type': 'application/json' };
    if (process.env.ALERT_WEBHOOK_SECRET) {
      headers['x-webhook-secret'] = process.env.ALERT_WEBHOOK_SECRET;
    }

    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(alertObj),
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      console.warn(`[Watchdog] Webhook returned HTTP ${response.status}`);
      return { delivered: false, status: response.status };
    }
    return { delivered: true };
  } catch (err) {
    console.error('[Watchdog] Webhook delivery error:', err.message);
    return { delivered: false, error: err.message };
  }
}

/**
 * Tracks LWT Online/Offline transitions and fires delayed offline alerts to avoid false alarms.
 */
function handleBoardPresenceChange(board, isOnline) {
  if (!board || !board.mqtt_topic) return;
  const topic = board.mqtt_topic;

  if (isOnline) {
    const existingTimer = offlineTimers.get(topic);
    if (existingTimer) {
      clearTimeout(existingTimer);
      offlineTimers.delete(topic);
    }

    if (alertedOfflineBoards.has(topic)) {
      alertedOfflineBoards.delete(topic);
      sendAlert({
        type: 'board_online',
        title: `Board Back Online: ${board.name}`,
        message: `${board.name} (${board.room} / ${topic}) reconnected to MQTT.`,
        boardTopic: topic,
      });
    }
    return;
  }

  // Board went offline: schedule alert after grace period if not already scheduled
  if (offlineTimers.has(topic) || alertedOfflineBoards.has(topic)) return;

  const graceMs = getOfflineGraceMs();
  const timer = setTimeout(() => {
    offlineTimers.delete(topic);
    const latest = db.getBoardByTopic(topic);
    if (latest && !latest.online) {
      alertedOfflineBoards.add(topic);
      sendAlert({
        type: 'board_offline',
        title: `Board Offline Alert: ${latest.name}`,
        message: `${latest.name} (${latest.room} / ${topic}) has been offline for over ${Math.round(graceMs / 60000)} minute(s). Check Wi-Fi or power supply.`,
        boardTopic: topic,
      });
    }
  }, graceMs);

  timer.unref();
  offlineTimers.set(topic, timer);
}

module.exports = {
  initWatchdog,
  stopWatchdog,
  sendAlert,
  handleBoardPresenceChange,
};
