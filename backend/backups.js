'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');
const db = require('./database');

const MAX_BACKUPS_PER_BOARD = 5;

/**
 * Validates that an IPv4 address belongs strictly to a private RFC1918 LAN subnet
 * (prevents SSRF toward 127.0.0.1, 169.254.169.254 cloud metadata, or public IPs).
 */
function isPrivateLanIpv4(ip) {
  if (!ip || net.isIPv4(ip) === false) return false;
  const [a, b] = ip.split('.').map(Number);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function getBackupDir() {
  if (process.env.BACKUP_DIR) return process.env.BACKUP_DIR;
  const dbPath = process.env.DB_PATH || path.join(__dirname, 'data', 'smarthome.db');
  return path.join(path.dirname(dbPath), 'backups');
}

function ensureBackupDir() {
  const dir = getBackupDir();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function pruneOldBackups(dir, boardTopic) {
  const prefix = `${boardTopic}_`;
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.dmp'))
    .sort()
    .reverse();

  for (const oldFile of files.slice(MAX_BACKUPS_PER_BOARD)) {
    fs.unlinkSync(path.join(dir, oldFile));
  }
}

/**
 * Downloads the Tasmota `.dmp` binary config backup over LAN HTTP (`http://<ip>/dl`).
 */
async function backupBoard(board) {
  if (!board || !isPrivateLanIpv4(board.ip_address)) {
    return {
      boardTopic: board ? board.mqtt_topic : 'unknown',
      success: false,
      error: 'Board IP address missing or not a valid private LAN IPv4 address.',
    };
  }

  const dir = ensureBackupDir();
  const safeTopic = board.mqtt_topic.replace(/[^a-zA-Z0-9_-]/g, '_');
  const url = `http://${board.ip_address}/dl`;

  const headers = {};
  if (process.env.TASMOTA_WEB_PASSWORD) {
    const token = Buffer.from(`admin:${process.env.TASMOTA_WEB_PASSWORD}`).toString('base64');
    headers.Authorization = `Basic ${token}`;
  }

  try {
    const response = await fetch(url, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const arrayBuf = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    if (buffer.length < 32) {
      throw new Error('Unexpected empty backup response from Tasmota');
    }

    const filename = `${safeTopic}_${formatTimestamp()}.dmp`;
    fs.writeFileSync(path.join(dir, filename), buffer);
    pruneOldBackups(dir, safeTopic);

    db.addLog({
      board_topic: board.mqtt_topic,
      action: 'BACKUP_OK',
      source: 'backup',
      details: `Saved ${filename} (${buffer.length} bytes)`,
    });

    return {
      boardTopic: board.mqtt_topic,
      success: true,
      filename,
      sizeBytes: buffer.length,
    };
  } catch (err) {
    return {
      boardTopic: board.mqtt_topic,
      success: false,
      error: err.message,
    };
  }
}

async function backupAllBoards() {
  const boards = db.getAllBoardsWithRelays().filter((b) => b.location_type === 'local' || b.ip_address);
  const results = [];
  for (const board of boards) {
    // Sequential to avoid saturating Wi-Fi or Pi network sockets
    const res = await backupBoard(board);
    results.push(res);
  }
  return {
    total: results.length,
    succeeded: results.filter((r) => r.success).length,
    failed: results.filter((r) => !r.success).length,
    results,
  };
}

function listBackups() {
  const dir = ensureBackupDir();
  return fs
    .readdirSync(dir)
    .filter((f) => /^[a-zA-Z0-9_-]+\.dmp$/.test(f))
    .map((filename) => {
      const stats = fs.statSync(path.join(dir, filename));
      const topicPart = filename.replace(/_\d{8}_\d{6}\.dmp$/, '');
      return {
        filename,
        boardTopic: topicPart,
        sizeBytes: stats.size,
        createdAt: stats.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function getBackupFilePath(filename) {
  const safeName = path.basename(String(filename || ''));
  if (!/^[a-zA-Z0-9_-]+\.dmp$/.test(safeName)) {
    return null;
  }
  const fullPath = path.join(ensureBackupDir(), safeName);
  return fs.existsSync(fullPath) ? fullPath : null;
}

module.exports = {
  isPrivateLanIpv4,
  backupBoard,
  backupAllBoards,
  listBackups,
  getBackupFilePath,
};
